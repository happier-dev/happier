import { isPluginError, PluginError, type PluginWorkItemV1 } from '@happier-dev/plugin-sdk';
import { readTriageBeforeTakeV1, type TriageTaskClaimReceiptV1 } from '../actions/taskTakeProtocol.js';
import { isHostCancellation } from '../hostCancellation.js';
import {
  hasCompleteTodoMembershipV1, hasTodoEarlierWorkV1, readTodoClaimedSessionIdV1, readTodoOutsideTakeWorkBlockV1, readTodoReturnAcceptanceV1,
  sameTriageEntryReference, selectTodoOutsideTakeV1,
  InternalTaskStartBaseV1ProtocolSchema, InternalTaskBaseUnavailableV1ProtocolSchema,
} from '@happier-dev/plugin-sdk/protocol';
import type { TriageDataActionContext } from '../actions/dataContext.js';
import { triageTaskWriteInvocationFailureV1 } from '../actions/taskWriteFailure.js';

import type { InternalTaskBaseUnavailableV1, InternalTaskStartAdmissionV1, InternalTaskStartBaseV1,
  InternalTaskStartReadInputV1, InternalTaskStartTransitionInputV1 } from '@happier-dev/plugin-sdk/protocol';
import { classifyTriageReadRefusalV1, TRIAGE_EXACT_READ_CONTENT_WITHHELD_MESSAGE_V1 } from '../sourceResourceFailure.js';
import { isPluginActionApprovalRequestCreated, type ActionApprovalRequestCreatedResult, type PluginActionInputById, type PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import {
  INTERNAL_TASK_STATES_V1, internalTaskStateV1, projectInternalTaskObservationContentV1, projectInternalTaskSessionDisplayV1, projectTriageDisplayTextV1, projectTriageTaskReturnMergeV1,
  type TriageGetPresentV1,
  type TriageConfiguredSourceInstanceV1, type TriageEntryRefV1,
  type TriageDetailSurfaceInputV1, type TriageGetInputV1, type TriageGetResultV1, type TriageScanInputV1, type TriageScanResultV1,
  type TriageSourceEntryLocalRefV1, type TriageTaskFieldsV1,
  type TriageTaskCreateInputV1, type TriageTaskEditInputV1, type TriageTaskTransitionInputV1,
  type TriageTaskWriteResultV1, type TriageSourceLinkSessionInputV1, type TriageSourceLinkSessionResultV1,
  type TriageSourceReadSessionLinksInputV1, type TriageSourceReadSessionLinksResultV1, type TriageSourceSessionLinksSliceV1,
} from '@happier-dev/triage-protocol/v1';

import { INTERNAL_TASK_SOURCE_V1, INTERNAL_TASK_SOURCE_LABEL_V1, INTERNAL_TASK_OWNERSHIP_SCOPE_V1, internalTaskLocalRefV1, internalTaskOwnerAccountIdV1, isInternalTaskReferenceV1, type TaskResourceAddressV1 } from './identity.js';
export { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from './identity.js';
import { isInternalTaskConfiguredInstanceV1 } from './configuration.js';
import { readInternalTaskAskV1, type InternalTaskDetailDataV1 } from './detailData.js';
import { INTERNAL_TASK_DATA_UNAVAILABLE_V1 } from './failure.js';
import { indexTriagePersonalTaskOrderV1 } from './listProjection.js';
export { INTERNAL_TASK_DRAFT_V1, isInternalTaskConfiguredInstanceV1 } from './configuration.js';
export { INTERNAL_TASK_STATES_V1, internalTaskStateV1 };
export { projectInternalTaskSessionDisplayV1 } from '@happier-dev/triage-protocol/v1';

export type TaskList = Extract<PluginActionResultById['tasks.internal.list'], { status: 'ok' }>;
/** This source addresses one Task, so a saved plan's answer never comes back to it. */
type TaskRead = Exclude<PluginActionResultById['tasks.internal.read'], { status: 'unavailable' | 'plan_applied' | 'task_claimed' | 'task_choices' }>;
type Task = TaskList['todos'][number];
export function readInternalTaskStatusFacts(task: Task | undefined): Readonly<{
  takenBySessionId: string | undefined;
  hasEarlierWork: true | undefined;
  savedJobLeadSessionId: string | undefined;
}> {
  return {
    takenBySessionId: readTodoClaimedSessionIdV1(task),
    hasEarlierWork: task !== undefined && hasTodoEarlierWorkV1(task) ? true : undefined,
    savedJobLeadSessionId: task?.group === true ? readSavedLeadSessionId(task) : undefined,
  };
}
type TaskFields = Exclude<PluginActionInputById['tasks.internal.edit'], { expectedLeadSessionId: string | null }>['fields'];
type TaskReadContext = Pick<TriageDataActionContext, 'signal'> & Readonly<{ services: Pick<TriageDataActionContext['services'], 'actions'> }>;
type TaskListReadContext = Readonly<{
  signal: AbortSignal;
  services: { actions: {
    execute(
      action: 'tasks.internal.list',
      input: PluginActionInputById['tasks.internal.list'],
      options: { signal: AbortSignal },
    ): Promise<PluginActionResultById['tasks.internal.list'] | ActionApprovalRequestCreatedResult>;
  } };
}>;
const UNAVAILABLE = INTERNAL_TASK_DATA_UNAVAILABLE_V1;
const INVALID_ADDRESS = { class: 'unsupportedContract', code: 'invalidTaskAddress' } as const;

export const INTERNAL_TASK_SORT_FIELDS_V1 = Object.freeze(['updated', 'created', 'status', 'due'] as const);
export const INTERNAL_TASKS_FOLDED_SUFFIX_REASON_V1 = 'internalTasksFoldedSuffix' as const;
/** Fields this adapter maps to internal task writes; the contribution advertises this same subset. */
export const INTERNAL_TASK_EDIT_FIELDS_V1 = Object.freeze(['title', 'body', 'howTested', 'assigneeIds', 'labelIds', 'dueDate', 'parent', 'blockedBy', 'discussion'] as const);

function ownerOf(task: Task, list: Pick<TaskList, 'scope'>): string { return task.ownerAccountId ?? list.scope.accountId; }
function taskKey(id: string, ownerAccountId: string): string { return JSON.stringify([ownerAccountId, id]); }
function taskRef(id: string, ownerAccountId: string, viewerAccountId: string): TriageEntryRefV1 {
  return { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(id, ownerAccountId === viewerAccountId ? undefined : ownerAccountId) };
}
export type TaskLinkEntry = Pick<TriageDetailSurfaceInputV1['observation'], 'entryRef' | 'locator'>;
/** A Task taken from the issue has no link on it that could be removed. Another person's names who it is with. */
export type IssueLinkedTask = Readonly<{
  address: TriageEntryRefV1; title: string; state: Task['state']; facts: IssueTaskFacts; taken?: true; responsibleAccountId?: string;
}>;

export type IssueTaskChoice = IssueLinkedTask & Readonly<{ linked: boolean }>;

export type DetailTaskReturn = Readonly<{
  task: TaskResourceAddressV1;
  pullRequest?: NonNullable<Task['handoff']>['prRef'];
  sessionId: string;
  at?: number;
  report?: string;
}>;

export type DetailTaskMerge = Readonly<{
  address: TriageEntryRefV1;
  title: string;
  returnVersion: number;
  pullRequestUrl: string;
  input: Pick<PluginActionInputById['tasks.internal.transition'], 'taskId' | 'ownerAccountId' | 'scope' | 'expectedVersion'>;
}>;

/** What tells Tasks about one issue apart, since each takes the issue's title. */
/** `atWork`: that Session has the Task now, so how far it is speaks for the Task's own state. */
export type IssueTaskFacts = Readonly<Pick<Task, 'state' | 'createdAt' | 'updatedAt' | 'readiness'> & { sessionId?: string; atWork?: true }>;

export function readIssueTaskFacts(task: Task): IssueTaskFacts {
  const sessionId = task.attemptBinding?.sessionId ?? task.lastReturned?.by.sessionId
    ?? (task.assignee?.kind === 'session' ? task.assignee.sessionId : undefined);
  return { state: task.state, createdAt: task.createdAt, updatedAt: task.updatedAt,
    ...(task.readiness === undefined ? {} : { readiness: task.readiness }),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(task.group !== true && readInternalTaskStatusFacts(task).takenBySessionId !== undefined ? { atWork: true } : {}) };
}

export type IssueOwnTask = IssueLinkedTask & Readonly<{
  version: Task['version'];
  ownership: 'own' | 'shared';
  ownerAccountId: string;
  ownerDisplayName: Task['ownerDisplayName'];
  responsibleAccountId: Task['owner'];
  assignee: Task['assignee'];
  inJob: boolean;
  claim?: Readonly<{ attemptBinding: NonNullable<Task['attemptBinding']>; claimedAt: Task['claimedAt'] }>;
}>;
export type IssueFixBlock =
  | Readonly<{ reason: 'task_claimed' | 'task_review_pending'; task: IssueOwnTask; archivedTakeEligible?: false }>
  | Readonly<{ reason: 'task_choices'; tasks: readonly IssueOwnTask[] }>;

export type IssueTaskEnding = Readonly<{
  completed: boolean;
  pullRequestUrl?: string;
}>;

export type IssueTaskWork = IssueLinkedTask & Readonly<{
  jobTitle?: string;
  sessionIds: readonly string[];
  returned: DetailTaskReturn | null;
}>;

export const UNREAD_DETAIL_TASKS = {
  work: [] as readonly IssueTaskWork[],
  issueEndings: [] as readonly IssueTaskEnding[],
  tasks: [] as readonly IssueLinkedTask[], choices: [] as readonly IssueTaskChoice[],
  returns: [] as readonly DetailTaskReturn[], ownTasks: null, fixBlock: null, mergeTask: null,
};

/** Keep the return, Task edition and admitted requester together for the Action. */
function projectTaskMerge(pass: TaskList, task: Task, owner: string): DetailTaskMerge | null {
  const merge = projectTriageTaskReturnMergeV1(task);
  if (!merge) return null;
  const { expectedVersion, ...pullRequest } = merge;
  return {
    address: taskRef(task.id, owner, pass.scope.accountId),
    title: task.title,
    ...pullRequest,
    input: { taskId: task.id, expectedVersion, scope: pass.scope,
      ...(owner === pass.scope.accountId ? {} : { ownerAccountId: owner }) },
  };
}

/** Both detail pages consume the same authorized Task inventory; own Tasks, links and choices belong to an issue only. */
export function projectDetailTaskLinks(pass: TaskList | null, webUrl: string | undefined, issueRef: TriageEntryRefV1 | undefined, trackerUnavailable = false) {
  if (pass === null || (issueRef === undefined && webUrl === undefined)) return UNREAD_DETAIL_TASKS;
  const seen = new Set<string>();
  const ownTasks = new Map<Task, IssueOwnTask>();
  const inventory: { todo: Task; ownerAccountId: string; access?: Task['access'] }[] = [];
  const tasks: IssueLinkedTask[] = [];
  const work: IssueTaskWork[] = [];
  let jobs: ReturnType<typeof projectInternalTaskJobsV1> | undefined;
  const returns: DetailTaskReturn[] = [];
  const issueEndings: IssueTaskEnding[] = [];
  let mergeTask: DetailTaskMerge | null = null;
  const openChoices: IssueTaskChoice[] = [];
  const closedChoices: IssueTaskChoice[] = [];
  for (const task of pass.todos) {
    const owner = ownerOf(task, pass);
    const key = taskKey(task.id, owner);
    if (seen.has(key)) continue;
    seen.add(key);
    inventory.push({ todo: task, ownerAccountId: owner, access: task.access });
    const { about, handoff, lastReturned, report } = task;
    const linked = issueRef !== undefined && webUrl !== undefined && task.links?.some(link => link.url === webUrl) === true;
    const isAbout = issueRef !== undefined && about !== undefined && sameTriageEntryReference(about, issueRef);
    const currentHandoff = handoff !== undefined && lastReturned !== undefined && handoff.returnVersion === lastReturned.version
      ? handoff : undefined;
    if ((isAbout || linked) && task.state !== 'canceled') {
      issueEndings.push({
        completed: task.state === 'completed' && (handoff === undefined || currentHandoff !== undefined),
        ...(currentHandoff === undefined ? {} : { pullRequestUrl: currentHandoff.prRef.url }),
      });
    }
    let returned: DetailTaskReturn | null = null;
    if (lastReturned !== undefined && (issueRef === undefined
      ? currentHandoff !== undefined && currentHandoff.prRef.url === webUrl
      : (linked || isAbout) && (handoff === undefined || currentHandoff !== undefined))) {
      if (issueRef === undefined) mergeTask = projectTaskMerge(pass, task, owner);
      returned = {
        task: { ownerAccountId: owner, taskId: task.id },
        ...(currentHandoff === undefined ? {} : { pullRequest: currentHandoff.prRef }),
        sessionId: lastReturned.by.sessionId,
        // Later Task writes advance both the version and the update time.
        ...(task.version === lastReturned.version ? { at: task.updatedAt } : {}),
        ...(report === undefined ? {} : { report }),
      };
      returns.push(returned);
    }
    if (issueRef === undefined) continue;
    const projected = { address: taskRef(task.id, owner, pass.scope.accountId), title: task.title, state: task.state, facts: readIssueTaskFacts(task) };
    if (linked || isAbout) {
      if (task.parentId !== undefined) jobs ??= projectInternalTaskJobsV1(pass);
      const jobTitle = jobs?.get(task)?.task.title;
      const sessionIds = new Set([projected.facts.sessionId, returned?.sessionId].filter(id => id !== undefined));
      work.push({ ...projected, returned, sessionIds: [...sessionIds], ...(jobTitle === undefined ? {} : { jobTitle }) });
    }
    if (isAbout) {
      const ownTask: IssueOwnTask = {
        ...projected, version: task.version, ownership: owner === pass.scope.accountId ? 'own' : 'shared',
        ownerAccountId: owner, ownerDisplayName: task.ownerDisplayName, responsibleAccountId: task.owner,
        assignee: task.assignee, inJob: task.parentId !== undefined,
        ...(task.attemptBinding === undefined ? {} : { claim: { attemptBinding: task.attemptBinding, claimedAt: task.claimedAt } }),
      };
      ownTasks.set(task, ownTask);
      // Mine leads the page through Fix. Another person's, saved here, only stands beside it.
      const theirs = owner === pass.scope.accountId && task.owner !== undefined && task.owner !== owner;
      if (trackerUnavailable || theirs || lastReturned !== undefined) {
        tasks.push({ ...projected, taken: true, ...(theirs ? { responsibleAccountId: task.owner } : {}) });
      }
      continue;
    }
    if (webUrl === undefined) continue;
    if (linked) tasks.push(projected);
    if (task.access === 'view') continue;
    const choices = internalTaskStateV1(task.state).presentation === 'active' ? openChoices : closedChoices;
    choices.push({ ...projected, linked });
  }
  if (issueRef === undefined) return { ...UNREAD_DETAIL_TASKS, returns, mergeTask: returns.length === 1 ? mergeTask : null };
  const selection = selectTodoOutsideTakeV1(inventory, pass.scope.accountId, issueRef, ({ todo }) => todo.readiness);
  let fixBlock: IssueFixBlock | null = null;
  if (selection.kind === 'choices') {
    fixBlock = { reason: 'task_choices', tasks: selection.candidates.map(({ todo }) => ownTasks.get(todo)!) };
  } else if (selection.kind === 'selected') {
    const { todo } = selection.candidate;
    const reason = readTodoOutsideTakeWorkBlockV1(todo.readiness);
    if (reason !== undefined) fixBlock = {
      reason, task: ownTasks.get(todo)!, ...(selection.loose ? {} : { archivedTakeEligible: false as const }),
    };
  }
  return { tasks, work, choices: [...openChoices, ...closedChoices], returns, issueEndings, ownTasks: [...ownTasks.values()], fixBlock, mergeTask: null };
}

/** A Task or phase page already names the Task whose return it displays. */
export function projectReturnedTaskMerge(
  pass: TaskList,
  address: TriageEntryRefV1,
  returnVersion: number,
): DetailTaskMerge | null {
  const owner = internalTaskOwnerAccountIdV1(address, pass.scope.accountId);
  if (owner === null) return null;
  const task = pass.todos.find(task => task.id === address.entryId && ownerOf(task, pass) === owner);
  if (task?.lastReturned?.version !== returnVersion) return null;
  return projectTaskMerge(pass, task, owner);
}

function blockerRef(blocker: NonNullable<Task['blockedBy']>[number], ownerAccountId: string, viewerAccountId: string): TriageEntryRefV1 {
  if (typeof blocker === 'string') return taskRef(blocker, ownerAccountId, viewerAccountId);
  // Stored personal references, like bare ids, were authored in the task owner's Account.
  return isInternalTaskReferenceV1(blocker) && blocker.collisionScope === 'personal'
    ? taskRef(blocker.entryId, ownerAccountId, viewerAccountId) : blocker;
}
export { taskRef as internalTaskRef, blockerRef as internalTaskBlockerRef };
function admitsRef(ref: TriageSourceEntryLocalRefV1): boolean { return internalTaskOwnerAccountIdV1(ref, '') !== null; }

function taskDueDate(task: Task): string | null {
  return task.dueAt === undefined ? null : new Date(task.dueAt).toISOString();
}

/** The private unfinished rank wins. Finished and shared Tasks have no rank in this Account. */
export function orderInternalJobTasks(list: TaskList, tasks: readonly Task[]): Task[] {
  const viewer = list.scope.accountId;
  const rankOf = indexTriagePersonalTaskOrderV1(list.undoneOrder, viewer);
  return tasks.map(task => ({ task, rank: rankOf(taskRef(task.id, ownerOf(task, list), viewer)) ?? -1 }))
    .sort((a, b) => a.rank - b.rank || a.task.createdAt - b.task.createdAt)
    .map(({ task }) => task);
}

const inFlightTaskListReads = new WeakMap<object, Promise<TaskList | null>>();
const passTaskListReads = new WeakMap<object, Promise<TaskList | null>>();

async function executeTaskList(context: TaskListReadContext, input: PluginActionInputById['tasks.internal.list']): Promise<TaskList | null> {
  try {
    const result = await context.services.actions.execute('tasks.internal.list', input, { signal: context.signal });
    return !isPluginActionApprovalRequestCreated(result) && result.status === 'ok' ? result : null;
  } catch (error) { if (isHostCancellation(error, context.signal) || isPluginError(error)) throw error; return null; }
}

async function readTasks(context: TaskListReadContext, input: PluginActionInputById['tasks.internal.list'] = {}): Promise<TaskList | null> {
  if (Object.keys(input).length > 0) return executeTaskList(context, input);
  const passRead = passTaskListReads.get(context);
  if (passRead !== undefined) return passRead;
  const inFlight = inFlightTaskListReads.get(context);
  if (inFlight !== undefined) return inFlight;
  const read = executeTaskList(context, input).finally(() => {
    if (inFlightTaskListReads.get(context) === read) inFlightTaskListReads.delete(context);
  });
  inFlightTaskListReads.set(context, read);
  return read;
}
export { readTasks as readInternalTaskList };

/**
 * Shares one admitted `tasks.internal.list` inventory read across all readers
 * participating in the same pass `context` (e.g. `listEntries`, `sourceSessionRelations`,
 * and `workItems/runtime`), without any TTL cache or cross-pass retention.
 */
export function readPassInternalTaskList(context: TaskListReadContext): Promise<TaskList | null> {
  let read = passTaskListReads.get(context);
  if (read === undefined) {
    read = readTasks(context);
    passTaskListReads.set(context, read);
  }
  return read;
}

type TaskStartReadResult = Exclude<PluginActionResultById['tasks.internal.read'], { status: 'plan_applied' }>;

async function executeTaskRead(localRef: TriageSourceEntryLocalRefV1, context: TaskReadContext, start?: InternalTaskStartReadInputV1) {
  try {
    const ownerAccountId = localRef.collisionScope === 'personal' ? undefined : internalTaskOwnerAccountIdV1(localRef, '')!;
    const result = await context.services.actions.execute('tasks.internal.read', { taskId: localRef.entryId,
      ...(ownerAccountId === undefined ? {} : { ownerAccountId }), ...(start === undefined ? {} : { start }) }, { signal: context.signal });
    return isPluginActionApprovalRequestCreated(result) ? null : result;
  } catch (error) { if (isHostCancellation(error, context.signal) || isPluginError(error)) throw error; return null; }
}

export async function readInternalTask(localRef: TriageSourceEntryLocalRefV1, context: TaskReadContext): Promise<TaskRead | null> {
  const result = await executeTaskRead(localRef, context);
  return result !== null && ('todo' in result || 'reason' in result) ? result : null;
}

export async function readInternalTaskStartV1(localRef: TriageSourceEntryLocalRefV1, context: TaskReadContext,
  start: InternalTaskStartReadInputV1): Promise<TaskStartReadResult> {
  const result = await executeTaskRead(localRef, context, start);
  return result !== null && result.status !== 'plan_applied' ? result : { status: 'unavailable' };
}

/** All projections join owner-relative parent ids; unreadable siblings leave membership unknown. */
type TaskChildren = Readonly<{ tasks: readonly Task[]; complete: boolean }>;

function indexChildren(list: TaskList, parents: readonly Task[]): ReadonlyMap<string, TaskChildren> {
  const unavailableOwners = new Set(list.unavailableTasks?.map(task => task.ownerAccountId));
  const childrenByParent = new Map<string, { tasks: Task[]; complete: boolean }>(parents.map(task => {
    const owner = ownerOf(task, list);
    const complete = hasCompleteTodoMembershipV1(owner, list.scope.accountId, unavailableOwners);
    return [taskKey(task.id, owner), { tasks: [], complete }];
  }));
  if (parents.length > 0) for (const task of list.todos) {
    const parentId = task.parentId;
    if (parentId !== undefined) childrenByParent.get(taskKey(parentId, ownerOf(task, list)))?.tasks.push(task);
  }
  return childrenByParent;
}

export type InternalTaskJobV1 = Readonly<{ task: Task; total: number; completed?: number;
  claims: readonly Readonly<{ sessionId: string; readiness?: Task['readiness'] }>[] }>;

/** Every Task inside a job, by the outermost job the reader can open. A cycle or an ordinary parent makes no job. */
export function projectInternalTaskJobsV1(list: TaskList): ReadonlyMap<Task, InternalTaskJobV1> {
  const byKey = new Map(list.todos.map(task => [taskKey(task.id, ownerOf(task, list)), task]));
  const members = new Map<Task, Task[]>();
  for (const task of list.todos) {
    const seen = new Set([task]);
    let job: Task | undefined;
    for (let at = task; at.parentId !== undefined;) {
      const parent = byKey.get(taskKey(at.parentId, ownerOf(at, list)));
      if (parent === undefined || seen.has(parent)) break;
      seen.add(parent);
      if (parent.group === true) job = parent;
      at = parent;
    }
    if (job === undefined) continue;
    const inside = members.get(job);
    if (inside === undefined) members.set(job, [task]);
    else inside.push(task);
  }
  // One membership rule says whether a count is the whole job's.
  const membership = indexChildren(list, [...members.keys()]);
  const jobs = new Map<Task, InternalTaskJobV1>();
  for (const [job, inside] of members) {
    const pieces = inside.filter(task => task.group !== true);
    const facts: InternalTaskJobV1 = { task: job, total: pieces.length,
      ...(membership.get(taskKey(job.id, ownerOf(job, list)))?.complete === true
        ? { completed: pieces.filter(task => task.done).length } : {}),
      claims: pieces.flatMap(task => {
        const sessionId = task.state === 'started' ? readTodoClaimedSessionIdV1(task) : undefined;
        return sessionId === undefined ? [] : [{ sessionId, ...(task.readiness === undefined ? {} : { readiness: task.readiness }) }];
      }) };
    for (const task of inside) jobs.set(task, facts);
  }
  return jobs;
}

/** How the reader is involved in a Task: this decides whether it stands under Mine. */
function involvementOf(task: Task, list: Pick<TaskList, 'scope'>): ('assignee' | 'author' | 'shared')[] {
  return [...(task.owner === list.scope.accountId ? ['assignee' as const] : []),
    ...(task.createdBy === list.scope.accountId ? ['author' as const] : []),
    ...(task.sharedByName === true ? ['shared' as const] : [])];
}

function observation(task: Task, list: Pick<TaskList, 'scope'>, children?: TaskChildren,
  content = projectInternalTaskObservationContentV1(task),
): Extract<TriageGetResultV1, { kind: 'present' }> {
  const { title, scopeLabel, state, facts, projectionTruncated } = content.snapshot;
  const dueDate = taskDueDate(task);
  const ownerAccountId = ownerOf(task, list);
  const assignee = task.owner;
  // An Account id is no name: the screen reads the person's name from the directory instead.
  const assigneeName = assignee === ownerAccountId ? task.ownerDisplayName ?? undefined : undefined;
  const assigneeLabel = assignee === undefined && task.assignee === undefined ? null
    : assigneeName === undefined ? undefined : projectTriageDisplayTextV1(assigneeName).value || undefined;
  const ref = (id: string) => taskRef(id, ownerAccountId, list.scope.accountId);
  return {
    kind: 'present', localRef: internalTaskLocalRefV1(task.id, ownerAccountId === list.scope.accountId ? undefined : ownerAccountId),
    locator: content.locator,
    snapshot: { v: 1, title, scopeLabel, scopeDisplayName: INTERNAL_TASK_SOURCE_LABEL_V1,
      scopeUnitId: ownerAccountId === list.scope.accountId ? INTERNAL_TASK_OWNERSHIP_SCOPE_V1.mine : INTERNAL_TASK_OWNERSHIP_SCOPE_V1.shared,
      state, createdAtMs: task.createdAt, facts,
      ...(task.labels === undefined ? {} : { labels: task.labels }),
      ...(task.labelColors === undefined ? {} : { labelColors: task.labelColors }),
      ...(task.access === 'view' ? { taskCapabilities: { editFields: [], transitions: [] } } : {}),
      ...(task.version === undefined ? {} : { version: task.version }),
      ...(task.readiness === undefined ? {} : { taskReadiness: task.readiness }),
      ...(task.startWorkspaceRefId === undefined ? {} : { startWorkspaceRefId: task.startWorkspaceRefId }),
      ...(assigneeLabel === undefined ? {} : { assigneeLabel }),
      ...(assignee === undefined ? {} : { assigneeAccountId: assignee }),
      ...(dueDate === null ? {} : { dueDate }),
      ...(task.state === 'completed' && task.completedAt !== undefined ? { completedAtMs: task.completedAt } : {}),
      relations: { ...(task.parentId === undefined ? {} : { parent: ref(task.parentId) }),
        blockedBy: (task.blockedBy ?? []).map(blocker => blockerRef(blocker, ownerAccountId, list.scope.accountId)),
        ...(children && (children.complete || children.tasks.length > 0) ? { children: {
          total: children.tasks.length, entries: children.tasks.map(child => ref(child.id)),
          ...(children.complete ? { completed: children.tasks.filter(child => child.done).length, complete: true as const } : {}),
        } } : {}) },
      ...(projectionTruncated ? { projectionTruncated } : {}),
    },
    viewer: { involvement: involvementOf(task, list), sourceAttention: { level: 'none' } }, sourceUpdatedAtMs: task.updatedAt,
  };
}

export async function scanInternalTasks(input: TriageScanInputV1, context: TriageDataActionContext): Promise<TriageScanResultV1> {
  if (!isInternalTaskConfiguredInstanceV1(input.instance)) return { kind: 'failed', failure: INVALID_ADDRESS };
  const list = await readTasks(context);
  return projectInternalTaskScan(input, list);
}

/** Scan, order and links consume this operation's already authorized Task inventory. */
export function projectInternalTaskScan(input: TriageScanInputV1, list: TaskList | null): TriageScanResultV1 {
  if (list === null) return { kind: 'failed', failure: UNAVAILABLE };
  const sort = input.sort;
  if (sort !== undefined && !INTERNAL_TASK_SORT_FIELDS_V1.some(field => field === sort.field)) return { kind: 'failed', failure: INVALID_ADDRESS };
  const sortKey = sort === undefined ? undefined : JSON.stringify([sort.field, sort.direction]);
  const completedSinceMs = input.completed?.kindIds.includes('task') ? input.completed.sinceMs : undefined;
  let after: string | undefined;
  let limit: number;
  if (input.page.kind === 'initial') limit = input.page.limit;
  else {
    try {
      const cursor: unknown = JSON.parse(input.page.continuation.token);
      if (typeof cursor !== 'object' || cursor === null || !('after' in cursor) || typeof cursor.after !== 'string'
        || !('limit' in cursor) || typeof cursor.limit !== 'number' || !Number.isSafeInteger(cursor.limit) || cursor.limit < 1
        || ('completedSinceMs' in cursor ? cursor.completedSinceMs : undefined) !== completedSinceMs
        || ('sortKey' in cursor ? cursor.sortKey : undefined) !== sortKey
        || Object.keys(cursor).some(key => key !== 'after' && key !== 'limit' && key !== 'completedSinceMs' && key !== 'sortKey')) return { kind: 'failed', failure: INVALID_ADDRESS };
      after = cursor.after; limit = cursor.limit;
    } catch { return { kind: 'failed', failure: INVALID_ADDRESS }; }
  }
  const keyOf = (task: Task) => taskKey(task.id, ownerOf(task, list));
  const byId = new Map(list.todos.map(task => [keyOf(task), task]));
  const shared = list.todos.filter(task => ownerOf(task, list) !== list.scope.accountId).sort((left, right) =>
    Number(left.done) - Number(right.done) || left.createdAt - right.createdAt
      || ownerOf(left, list).localeCompare(ownerOf(right, list)) || left.id.localeCompare(right.id));
  let ids = [...new Set([...list.undoneOrder.map(id => taskKey(id, list.scope.accountId)),
    ...list.completedOrder.map(id => taskKey(id, list.scope.accountId)),
    ...list.todos.filter(task => ownerOf(task, list) === list.scope.accountId).map(keyOf), ...shared.map(keyOf)])].filter(id => {
    const task = byId.get(id);
    return task !== undefined && (completedSinceMs === undefined || task.state !== 'completed'
      || task.completedAt !== undefined && task.completedAt >= completedSinceMs);
  });
  const inJob = sort === undefined ? projectInternalTaskJobsV1(list) : undefined;
  if (inJob !== undefined) {
    // A job's row stands for the Tasks inside it, so the first page goes to jobs and Tasks of their own.
    const isPiece = (id: string) => inJob.has(byId.get(id)!);
    ids = [...ids.filter(id => !isPiece(id)), ...ids.filter(isPiece)];
  }
  if (sort !== undefined) {
    const valueOf = (task: Task) => {
      switch (sort.field) {
        case 'updated': return task.updatedAt;
        case 'created': return task.createdAt;
        case 'status': return internalTaskStateV1(task.state).nativeLabel;
        case 'due': return taskDueDate(task);
        case 'repository': return null;
      }
    };
    ids.sort((leftId, rightId) => {
      const left = byId.get(leftId)!;
      const right = byId.get(rightId)!;
      const leftValue = valueOf(left);
      const rightValue = valueOf(right);
      // Missing fields remain last in either direction; equal values retain a stable native identity order.
      if (leftValue === null && rightValue !== null) return 1;
      if (rightValue === null && leftValue !== null) return -1;
      const primary = leftValue === null || rightValue === null ? 0
        : typeof leftValue === 'number' && typeof rightValue === 'number' ? leftValue - rightValue
        : String(leftValue).localeCompare(String(rightValue));
      return (sort.direction === 'asc' ? primary : -primary)
        || left.id.localeCompare(right.id) || ownerOf(left, list).localeCompare(ownerOf(right, list));
    });
  }
  const start = after === undefined ? 0 : ids.indexOf(after) + 1;
  if (after !== undefined && start === 0) return { kind: 'failed', failure: { class: 'transient', code: 'taskOrderChanged' } };
  const pageIds = ids.slice(start, start + limit);
  const childrenByParent = indexChildren(list, pageIds.map(id => byId.get(id)!));
  const page = pageIds.flatMap(id => {
    const task = byId.get(id);
    return task ? [observation(task, list, childrenByParent.get(id))] : [];
  });
  const unavailableCount = list.unavailableTasks?.length ?? 0;
  const listed = new Set(ids);
  // Only a job that stands in this list, and under Mine, speaks for the Tasks inside it.
  const remainingAreFoldedPieces = inJob !== undefined && ids.slice(start + limit).every(id => {
    const job = inJob.get(byId.get(id)!)?.task;
    return job !== undefined && listed.has(keyOf(job)) && involvementOf(job, list).length > 0;
  });
  return start + limit >= ids.length
    ? { kind: 'complete', observations: page, evidence: unavailableCount === 0 ? { kind: 'walkFinished' }
      : { kind: 'partial', reason: 'taskContentUnavailable' } }
    : { kind: 'page', observations: page, evidence: { kind: 'partial',
      reason: remainingAreFoldedPieces ? INTERNAL_TASKS_FOLDED_SUFFIX_REASON_V1 : 'pageLimit' },
      continuation: { v: 1, token: JSON.stringify({ after: ids[start + limit - 1], limit,
        ...(completedSinceMs === undefined ? {} : { completedSinceMs }),
        ...(sortKey === undefined ? {} : { sortKey }) }) } };
}

function readStartedByWorkflowRunId(result: object): string | undefined {
  return 'startedByWorkflowRunId' in result && typeof result.startedByWorkflowRunId === 'string'
    ? result.startedByWorkflowRunId : undefined;
}

export async function getInternalTask(input: TriageGetInputV1, context: TriageDataActionContext): Promise<TriageGetResultV1> {
  if (!isInternalTaskConfiguredInstanceV1(input.instance) || !admitsRef(input.localRef)) return { kind: 'unresolved', localRef: input.localRef, failure: INVALID_ADDRESS };
  const knownOwner = input.localRef.collisionScope === 'personal'
    ? context.accountScope?.accountId
    : internalTaskOwnerAccountIdV1(input.localRef, '') ?? undefined;
  const readChildren = (ownerAccountId: string, taskId: string) =>
    readTasks(context, { parent: { ownerAccountId, taskId } }).catch(error => {
      // Inverse children enrich the exact Task read; their absence does not hide its content.
      if (context.signal.aborted) throw error;
      return null;
    });
  const [result, prefetchedRelations] = knownOwner !== undefined
    ? await Promise.all([readInternalTask(input.localRef, context), readChildren(knownOwner, input.localRef.entryId)])
    : [await readInternalTask(input.localRef, context), undefined];
  if (result === null) return { kind: 'unresolved', localRef: input.localRef, failure: UNAVAILABLE };
  if (result.status === 'present_content_withheld') {
    return { kind: result.status, localRef: internalTaskLocalRefV1(result.address.taskId,
      input.localRef.collisionScope === 'personal' ? undefined : result.address.ownerAccountId), reason: result.reason };
  }
  if (result.status === 'failed' || result.status === 'refused') {
    const refusal = classifyTriageReadRefusalV1(result.reason);
    if (refusal === 'absent') return { kind: 'absent', localRef: input.localRef };
    return { kind: 'unresolved', localRef: input.localRef,
      failure: { class: refusal === 'access' ? 'permission' : 'transient', code: result.reason } };
  }
  const task = result.todo;
  const owner = ownerOf(task, result);
  // The exact read owns the Task. The same admitted list owner supplies only its children.
  const relations = prefetchedRelations !== undefined && owner === knownOwner && task.id === input.localRef.entryId
    ? prefetchedRelations
    : await readChildren(owner, task.id);
  const children = relations === null ? undefined : indexChildren(relations, [task]).get(taskKey(task.id, owner));
  const holder = task.readiness?.ready === false && task.readiness.reason === 'on_hold' && task.readiness.taskId !== task.id
    ? task.readiness.taskId : undefined;
  let holderTask: Task | undefined;
  if (holder !== undefined) {
    const admitted = passTaskListReads.get(context);
    if (admitted !== undefined) {
      const inventory = await admitted;
      holderTask = inventory?.todos.find(candidate => candidate.id === holder && ownerOf(candidate, inventory) === owner);
    } else {
      const holderRead = await readInternalTask(internalTaskLocalRefV1(holder, owner === result.scope.accountId ? undefined : owner), context)
        .catch(error => {
          if (context.signal.aborted) throw error;
          return null;
        });
      if (holderRead?.status === 'applied') holderTask = holderRead.todo;
    }
  }
  return taskGetResult(task, result, input.localRef, children, projectInternalTaskSessionLinks(input, {
    scope: result.scope, todos: [task],
  }), holderTask, result.returnedAtMs, readStartedByWorkflowRunId(result));
}

function taskGetResult(task: Task, list: Pick<TaskList, 'scope'>, localRef: TriageSourceEntryLocalRefV1,
  children?: TaskChildren, sessionLinks?: InternalTaskDetailDataV1['sessionLinks'], holderTask?: Task,
  returnedAtMs?: number, startedByWorkflowRunId?: string): TriageGetPresentV1 {
  const owner = ownerOf(task, list);
  const assignee = task.owner;
  const ask = readInternalTaskAskV1(task);
  const acceptance = readTodoReturnAcceptanceV1(task);
  const { savedJobLeadSessionId, hasEarlierWork } = readInternalTaskStatusFacts(task);
  const pause = task.readiness?.ready === false && task.readiness.reason === 'on_hold' ? task.readiness : undefined;
  const pauseHolder = pause?.taskId === task.id ? task : holderTask;
  const content = projectInternalTaskObservationContentV1(task);
  return { ...observation(task, list, children, content), localRef, taskFields: {
    title: task.title, body: content.body, howTested: task.howTested ?? '', assigneeIds: assignee === undefined ? [] : [assignee],
    labelIds: [...(task.labels ?? [])], dueDate: taskDueDate(task),
    parent: task.parentId === undefined ? null : taskRef(task.parentId, owner, list.scope.accountId),
    blockedBy: (task.blockedBy ?? []).map(blocker => blockerRef(blocker, owner, list.scope.accountId)),
    discussion: task.discussion ?? null,
  }, detailData: {
    state: task.state,
    ...(startedByWorkflowRunId === undefined ? {} : { startedByWorkflowRunId }),
    ...(task.startWorkspaceRefId === undefined ? {} : { startWorkspaceRefId: task.startWorkspaceRefId }),
    ...('lastAttemptFailed' in task && task.lastAttemptFailed === true ? { lastAttemptFailed: true as const } : {}),
    ...(task.completedBy === undefined ? {} : { completedBy: task.completedBy }),
    ...(hasEarlierWork === undefined ? {} : { hasEarlierWork }),
    ...(savedJobLeadSessionId === undefined ? {} : { savedJobLeadSessionId }),
    ...(task.group === true ? { group: true as const } : {}),
    ...(pause === undefined ? {} : { pause: { taskId: pause.taskId, ...pause.hold,
      ...(pauseHolder?.workSpendingLimitReachedAt === pause.hold.at ? { limitReached: true as const } : {}),
      ...(holderTask === undefined ? {} : { title: projectTriageDisplayTextV1(holderTask.title).value }) },
      ...(holderTask?.access === undefined ? {} : { pauseAccess: holderTask.access }) }),
    ...(task.notes === undefined ? {} : { notes: task.notes }),
    ...(task.howTested === undefined ? {} : { howTested: task.howTested }),
    ...(task.access === undefined ? {} : { access: task.access }),
    ...(task.links === undefined ? {} : { links: task.links }),
    ...(task.runLink === undefined ? {} : { runLink: task.runLink }),
    ...(ask === undefined ? {} : { ask }),
    ...(!("canChooseSavedLead" in task) || task.canChooseSavedLead !== true ? {} : { canChooseSavedLead: true }),
    ...(task.lastReturned === undefined ? {} : { earlierResult: {
      ...task.lastReturned,
      ...(task.report === undefined ? {} : { report: task.report }),
      ...(task.results === undefined ? {} : { results: task.results }),
      ...(task.branch === undefined ? {} : { branch: task.branch }),
      ...(task.runLink === undefined ? {} : { runLink: task.runLink }),
      ...(task.handoff === undefined ? {} : {
        pullRequestUrl: task.handoff.prRef.url,
        ...(task.handoff.prRef.headSha === undefined ? {} : { pullRequestHeadSha: task.handoff.prRef.headSha }),
      }),
    } }),
    // The returned result is a closed object in older App readers.
    ...(returnedAtMs === undefined ? {} : { returnedAtMs }),
    ...(acceptance === undefined ? {} : { acceptance }),
    ...(sessionLinks === undefined ? {} : { sessionLinks }),
    ...(task.assignee === undefined || task.assignee.kind === 'person' ? {}
      : { assignedAgent: task.assignee.kind === 'session' ? { sessionId: task.assignee.sessionId } : {} }),
    ...(task.attemptBinding === undefined ? {} : { claim: { attemptBinding: task.attemptBinding,
      ...(task.claimedAt === undefined ? {} : { claimedAt: task.claimedAt }) } }),
  } satisfies InternalTaskDetailDataV1 };
}

type OwnTaskFacts = Pick<NonNullable<PluginWorkItemV1['task']>, 'workSpendingLimit' | 'workSpendingLimitReachedAt' | 'hold' | 'trackerCopyAttempt' | 'creationIntent' | 'savedPlanJobTaskId'>;

export type InternalTaskBatchResultV1 = Readonly<{
  observation: Exclude<TriageGetResultV1, { kind: 'present_content_withheld' }>;
  sessionLinks: TriageSourceReadSessionLinksResultV1;
  claim?: Task['attemptBinding'];
  finishedAtMs?: number;
  hasEarlierWork?: true;
  savedJobLeadSessionId?: string;
  savedLeadSessionId?: string;
  about?: TriageEntryRefV1;
  ownTaskFacts?: OwnTaskFacts;
  parent?: Readonly<{ ref: TriageEntryRefV1; title: string }>;
  group?: true;
}>;

function readSavedLeadSessionId(task: Task): string | undefined {
  return 'savedLeadSessionId' in task && typeof task.savedLeadSessionId === 'string' ? task.savedLeadSessionId : undefined;
}

/** One operation's authorized inventory serves every selected task and its links. */
export async function getInternalTasks(inputs: readonly TriageGetInputV1[], context: TaskReadContext,
  admittedList?: TaskList | null, includeNativeTaskFacts?: true): Promise<readonly InternalTaskBatchResultV1[]> {
  if (inputs.length === 0) return [];
  const list = admittedList === undefined ? await readTasks(context) : admittedList;
  const byId = new Map(list?.todos.map(task => [taskKey(task.id, ownerOf(task, list)), task]));
  const unavailable = new Map(list?.unavailableTasks?.map(task => [taskKey(task.taskId, task.ownerAccountId), task]));
  const selected = inputs.map(input => list === null ? undefined
    : byId.get(taskKey(input.localRef.entryId, internalTaskOwnerAccountIdV1(input.localRef, list.scope.accountId) ?? '')));
  const children = list === null ? new Map<string, TaskChildren>()
    : indexChildren(list, selected.filter((task): task is Task => task !== undefined));
  return inputs.map((input, index): InternalTaskBatchResultV1 => {
    if (!isInternalTaskConfiguredInstanceV1(input.instance) || !admitsRef(input.localRef)) return {
      observation: { kind: 'unresolved', localRef: input.localRef, failure: INVALID_ADDRESS },
      sessionLinks: { kind: 'failed', failure: INVALID_ADDRESS },
    };
    if (list === null) return {
      observation: { kind: 'unresolved', localRef: input.localRef, failure: UNAVAILABLE },
      sessionLinks: { kind: 'failed', failure: UNAVAILABLE },
    };
    const task = selected[index];
    const key = taskKey(input.localRef.entryId, internalTaskOwnerAccountIdV1(input.localRef, list.scope.accountId)!);
    const missing = unavailable.get(key);
    const savedLeadSessionId = task && readSavedLeadSessionId(task);
    const ownTask: (Task & OwnTaskFacts) | undefined = includeNativeTaskFacts && task && ownerOf(task, list) === list.scope.accountId
      ? task : undefined;
    const workSpendingLimit = ownTask?.workSpendingLimit;
    const workSpendingLimitReachedAt = ownTask?.workSpendingLimitReachedAt;
    const hold = ownTask?.hold;
    const trackerCopyAttempt = ownTask?.trackerCopyAttempt;
    const creationIntent = ownTask?.creationIntent;
    const savedPlanJobTaskId = ownTask?.savedPlanJobTaskId;
    const parent = includeNativeTaskFacts && task?.parentId !== undefined
      ? byId.get(taskKey(task.parentId, ownerOf(task, list))) : undefined;
    const holder = task?.readiness?.ready === false && task.readiness.reason === 'on_hold' && task.readiness.taskId !== task.id
      ? byId.get(taskKey(task.readiness.taskId, ownerOf(task, list))) : undefined;
    const { takenBySessionId, hasEarlierWork, savedJobLeadSessionId } = readInternalTaskStatusFacts(task);
    const claim = takenBySessionId === undefined ? undefined : task?.attemptBinding;
    const finishedAtMs = includeNativeTaskFacts && (task?.state === 'ready_for_review' || task?.state === 'completed')
      ? task.lastReturned !== undefined ? task.lifecycle?.returned?.occurredAt : task.completedAt
      : undefined;
    return {
      ...(claim === undefined ? {} : { claim }),
      ...(finishedAtMs === undefined ? {} : { finishedAtMs }),
      ...(hasEarlierWork === undefined ? {} : { hasEarlierWork }),
      ...(savedJobLeadSessionId === undefined ? {} : { savedJobLeadSessionId }),
      observation: task === undefined
        ? { kind: 'unresolved', localRef: input.localRef, failure: missing === undefined
          ? { class: 'permission', code: 'task_not_found' } : UNAVAILABLE }
        : taskGetResult(task, list, input.localRef, children.get(key), undefined, holder),
      sessionLinks: projectInternalTaskSessionLinks(input, { scope: list.scope, todos: task === undefined ? [] : [task],
        ...(missing === undefined ? {} : { unavailableTasks: [missing] }) }),
      ...(savedLeadSessionId === undefined ? {} : { savedLeadSessionId }),
      ...(includeNativeTaskFacts && task?.about ? { about: task.about } : {}),
      ...(workSpendingLimit === undefined && workSpendingLimitReachedAt === undefined && hold === undefined && trackerCopyAttempt === undefined && creationIntent === undefined && savedPlanJobTaskId === undefined ? {} : { ownTaskFacts: {
        ...(workSpendingLimit === undefined ? {} : { workSpendingLimit }),
        ...(workSpendingLimitReachedAt === undefined ? {} : { workSpendingLimitReachedAt }),
        ...(hold === undefined ? {} : { hold }),
        ...(trackerCopyAttempt === undefined ? {} : { trackerCopyAttempt }),
        ...(creationIntent === undefined ? {} : { creationIntent }),
        ...(savedPlanJobTaskId === undefined ? {} : { savedPlanJobTaskId }),
      } }),
      ...(parent === undefined ? {} : { parent: {
        ref: taskRef(parent.id, ownerOf(parent, list), list.scope.accountId),
        title: projectInternalTaskSessionDisplayV1(parent.id, projectTriageDisplayTextV1(parent.title).value).snapshot.title,
      } }),
      ...(includeNativeTaskFacts && task?.group ? { group: true as const } : {}),
    };
  });
}

export function internalTaskEditFieldsV1(fields: TriageTaskFieldsV1): TaskFields | null {
  const supported: readonly string[] = INTERNAL_TASK_EDIT_FIELDS_V1;
  if (Object.keys(fields).some(field => !supported.includes(field)) || (fields.assigneeIds?.length ?? 0) > 1
    || (fields.parent != null && !isInternalTaskReferenceV1(fields.parent))) return null;
  const dueAt = fields.dueDate == null ? fields.dueDate : Date.parse(fields.dueDate);
  if (typeof dueAt === 'number' && !Number.isFinite(dueAt)) return null;
  return {
    ...(fields.title === undefined ? {} : { title: fields.title }), ...(fields.body === undefined ? {} : { notes: fields.body }),
    ...(fields.howTested === undefined ? {} : { howTested: fields.howTested }),
    ...(fields.assigneeIds === undefined ? {} : { owner: fields.assigneeIds[0] ?? null }),
    ...(fields.labelIds === undefined ? {} : { labels: [...fields.labelIds] }), ...(dueAt === undefined ? {} : { dueAt }),
    ...(fields.parent === undefined ? {} : { parentId: fields.parent }),
    ...(fields.blockedBy === undefined ? {} : { blockedBy: [...fields.blockedBy] }),
    ...(fields.discussion === undefined ? {} : { discussion: fields.discussion }),
  };
}

type InternalTaskWriteResult = TriageTaskWriteResultV1 & Readonly<{
  claimOwnedByCall?: true; taskStartBase?: InternalTaskStartBaseV1; baseUnavailable?: InternalTaskBaseUnavailableV1;
}> & Pick<TriageTaskClaimReceiptV1, 'beforeTake'>;
type HostWriteResult = PluginActionResultById['tasks.internal.create' | 'tasks.internal.edit' | 'tasks.internal.transition'];
type TaskWriteContext = Pick<TriageDataActionContext, 'signal'> & Readonly<{ services: Pick<TriageDataActionContext['services'], 'actions'> }>;
async function invokeWrite(operation: () => Promise<HostWriteResult | ActionApprovalRequestCreatedResult>,
  context: TaskWriteContext): Promise<InternalTaskWriteResult> {
  try { return projectInternalTaskWriteResultV1(await operation()); }
  catch (error) { if (context.signal.aborted) throw error; return triageTaskWriteInvocationFailureV1(error); }
}
const reusedTaskFieldNames = { howTested: 'howTested', owner: 'assigneeIds', dueAt: 'dueDate', labels: 'labelIds' } as const;

export function projectInternalTaskWriteResultV1(result: HostWriteResult | ActionApprovalRequestCreatedResult): InternalTaskWriteResult {
  if (isPluginActionApprovalRequestCreated(result)) return { kind: 'refused', reason: 'approvalRequired' };
  if (result.status === 'applied') {
    const retained = 'unappliedFields' in result && Array.isArray(result.unappliedFields) ? result.unappliedFields : [];
    const unappliedFields = Object.entries(reusedTaskFieldNames).filter(([field]) => retained.some(name => name === field)).map(([, field]) => field);
    return {
      kind: 'applied', observation: observation(result.todo, result),
      ...('unappliedNotes' in result && typeof result.unappliedNotes === 'string' ? { unappliedNotes: result.unappliedNotes } : {}),
      ...(unappliedFields.length === 0 ? {} : { unappliedFields }),
      ...('claimOwnedByCall' in result && result.claimOwnedByCall === true
        ? { claimOwnedByCall: true, ...readTriageBeforeTakeV1(result) } : {}),
      ...('taskStartBase' in result && result.taskStartBase !== undefined ? { taskStartBase: InternalTaskStartBaseV1ProtocolSchema.parse(result.taskStartBase) } : {}),
    };
  }
  return { ...internalTaskWriteFailureV1(result),
    ...('baseUnavailable' in result && result.baseUnavailable !== undefined ? { baseUnavailable: InternalTaskBaseUnavailableV1ProtocolSchema.parse(result.baseUnavailable) } : {}) };

}
type HostWriteFailure = Exclude<HostWriteResult | PluginActionResultById['tasks.internal.reorder'], { status: 'applied' }>;
/** What stopped a write of the host's own Task Actions, with the reason its owner gave. */
export function internalTaskWriteFailureV1(result: HostWriteFailure): Exclude<TriageTaskWriteResultV1, { kind: 'applied' }> {
  if (result.status === 'uncertain') return { kind: 'uncertain', failure: UNAVAILABLE };
  if (result.status === 'unknown') return { kind: 'uncertain', failure: { class: 'transient', code: result.reason } };
  // The reorder's result has no failed arm: an unreachable Home comes as a refusal, yet the same press can work later.
  if (result.status === 'refused' && result.reason !== 'server_unreachable') return { kind: 'refused', reason: result.reason };
  return { kind: 'failed', failure: result.status === 'failed' || result.status === 'refused' ? { class: 'transient', code: result.reason } : UNAVAILABLE };
}

export async function createInternalTask(input: TriageTaskCreateInputV1, context: TriageDataActionContext,
  about?: TriageEntryRefV1): Promise<TriageTaskWriteResultV1> {
  if (!isInternalTaskConfiguredInstanceV1(input.instance) || input.kindId !== 'task') return { kind: 'refused', reason: 'unsupportedKind' };
  if (input.placeId !== undefined) return { kind: 'refused', reason: 'unsupportedField' };
  const state = INTERNAL_TASK_STATES_V1.find(candidate => candidate === input.initialStatusId);
  if (input.initialStatusId !== undefined && state === undefined) return { kind: 'refused', reason: 'unsupportedTransition' };
  const fields = internalTaskEditFieldsV1(input.fields);
  if (!fields) return { kind: 'refused', reason: 'unsupportedField' };
  return invokeWrite(() => context.services.actions.execute('tasks.internal.create', { fields: {
    title: input.fields.title, ...(about === undefined ? {} : { about }), ...(fields.notes == null ? {} : { notes: fields.notes }),
    ...(fields.howTested == null ? {} : { howTested: fields.howTested }),
    ...(fields.owner == null ? {} : { owner: fields.owner }), ...(fields.dueAt == null ? {} : { dueAt: fields.dueAt }),
    ...(fields.parentId == null ? {} : { parentId: fields.parentId }), ...(fields.blockedBy == null ? {} : { blockedBy: fields.blockedBy }),
    ...(fields.labels == null ? {} : { labels: fields.labels }),
    ...(fields.discussion == null ? {} : { discussion: fields.discussion }),
    ...(state === undefined ? {} : { state }),
  } }, { signal: context.signal }), context);
}

export async function editInternalTask(input: TriageTaskEditInputV1, context: TriageDataActionContext): Promise<TriageTaskWriteResultV1> {
  if (!isInternalTaskConfiguredInstanceV1(input.instance) || !admitsRef(input.localRef)) return { kind: 'refused', reason: 'unsupportedKind' };
  const ownerAccountId = input.localRef.collisionScope === 'personal' ? undefined : internalTaskOwnerAccountIdV1(input.localRef, '')!;
  const fields = internalTaskEditFieldsV1(input.fields);
  if (!fields) return { kind: 'refused', reason: 'unsupportedField' };
  return invokeWrite(() => context.services.actions.execute('tasks.internal.edit', { taskId: input.localRef.entryId,
    ...(ownerAccountId === undefined ? {} : { ownerAccountId }),
    ...(input.expectedVersion === undefined ? {} : { expectedVersion: input.expectedVersion }), fields }, { signal: context.signal }), context);
}

export async function transitionInternalTask(input: TriageTaskTransitionInputV1, context: TaskWriteContext,
  start?: Readonly<{ choice?: InternalTaskStartTransitionInputV1; admission?: InternalTaskStartAdmissionV1 }>,
): Promise<InternalTaskWriteResult> {
  if (!isInternalTaskConfiguredInstanceV1(input.instance) || !admitsRef(input.localRef)) return { kind: 'refused', reason: 'unsupportedKind' };
  if ((input.fieldValues?.length ?? 0) > 0) return { kind: 'refused', reason: 'unsupportedField' };
  const state = INTERNAL_TASK_STATES_V1.find(candidate => candidate === input.transitionId);
  if (!state) return { kind: 'refused', reason: 'unsupportedTransition' };
  const ownerAccountId = input.localRef.collisionScope === 'personal' ? undefined : internalTaskOwnerAccountIdV1(input.localRef, '')!;
  return invokeWrite(() => context.services.actions.execute('tasks.internal.transition', { taskId: input.localRef.entryId,
    ...(ownerAccountId === undefined ? {} : { ownerAccountId }),
    ...(input.expectedVersion === undefined ? {} : { expectedVersion: input.expectedVersion }),
    ...(input.claim === undefined ? {} : { claim: input.claim }),
    // A yes moves the Task only as far as its pull request lets it; naming the state would complete it without the merge.
    ...(input.claim?.kind === 'accept' ? {} : { state }), ...(start?.choice === undefined ? {} : { start: start.choice }) },
    { signal: context.signal, ...(start?.admission === undefined ? {} : { admittedTaskStart: start.admission }) }), context);
}

export async function linkInternalTaskSession(input: TriageSourceLinkSessionInputV1, context: TriageDataActionContext): Promise<TriageSourceLinkSessionResultV1> {
  if (!isInternalTaskConfiguredInstanceV1(input.instance) || !admitsRef(input.localRef)) return { status: 'failed' };
  const ownerAccountId = input.localRef.collisionScope === 'personal' ? undefined : internalTaskOwnerAccountIdV1(input.localRef, '')!;
  const result = await context.services.actions.execute('tasks.internal.session.link', { taskId: input.localRef.entryId,
    ...(ownerAccountId === undefined ? {} : { ownerAccountId }),
    session: { sessionId: input.sessionId }, linked: input.linked }, { signal: context.signal });
  if (isPluginActionApprovalRequestCreated(result)) return { status: 'failed' };
  if (result.status === 'refused') throw new PluginError({ code: result.reason });
  if (result.status === 'unknown') throw new PluginError({ code: result.reason, effectAttempted: true });
  return result.status === 'unavailable' ? { status: 'failed' } : result;
}

export async function readInternalTaskSessionLinks(input: TriageSourceReadSessionLinksInputV1, context: TaskReadContext,
  admittedList?: TaskList | null): Promise<TriageSourceReadSessionLinksResultV1> {
  if ('sessionIds' in input) {
    const admitted = isInternalTaskConfiguredInstanceV1(input.instance);
    const list = admitted
      ? admittedList === undefined ? await readTasks(context) : admittedList
      : null;
    const sessionIds = new Set(input.sessionIds);
    const projected = list === null ? null : projectInternalTaskSessionLinks({ sessionIds }, list);
    const bySession = new Map<string, TaskSessionLink[]>();
    if (projected !== null) {
      for (const link of projected.links) {
        const links = bySession.get(link.sessionId) ?? [];
        links.push(link);
        bySession.set(link.sessionId, links);
      }
    }
    return { kind: 'sessionSet', slices: [...sessionIds].map(sessionId => {
      const links = bySession.get(sessionId) ?? [];
      const result: TriageSourceSessionLinksSliceV1 = projected === null
        ? { kind: 'failed', failure: admitted ? UNAVAILABLE : INVALID_ADDRESS }
        : projected.kind === 'partial' ? { ...projected, links } : { kind: 'complete', links };
      return { sessionId, result };
    }) };
  }

  if (!isInternalTaskConfiguredInstanceV1(input.instance) || !admitsRef(input.localRef)) return { kind: 'failed', failure: INVALID_ADDRESS };
  const read = await readInternalTask(input.localRef, context);
  if (read === null) return { kind: 'failed', failure: UNAVAILABLE };
  if (read.status !== 'applied') return { kind: 'failed', failure: { class: read.status === 'failed' ? 'transient' : 'permission', code: read.reason,
    ...(read.status === 'present_content_withheld' ? { detail: TRIAGE_EXACT_READ_CONTENT_WITHHELD_MESSAGE_V1 } : {}) } };
  return projectInternalTaskSessionLinks(input, { scope: read.scope, todos: [read.todo] });
}

type TaskSessionLink = Extract<TriageSourceSessionLinksSliceV1, { kind: 'complete' }>['links'][number];

export function projectInternalTaskSessionLinks(input: { localRef?: TriageSourceEntryLocalRefV1; sessionIds?: ReadonlySet<string> },
  list: Pick<TaskList, 'scope' | 'todos' | 'unavailableTasks'>): Exclude<TriageSourceSessionLinksSliceV1, { kind: 'failed' }> {
  const links: TaskSessionLink[] = [];
  for (const task of list.todos) {
    const ownerAccountId = ownerOf(task, list);
    if (input.localRef !== undefined && (input.localRef.entryId !== task.id
      || internalTaskOwnerAccountIdV1(input.localRef, list.scope.accountId) !== ownerAccountId)) continue;
    for (const [sessionId, linkedAtMs] of internalTaskSessionLinks(task, list.scope).links) {
      if (input.sessionIds !== undefined && !input.sessionIds.has(sessionId)) continue;
      links.push({ localRef: internalTaskLocalRefV1(task.id, ownerAccountId === list.scope.accountId ? undefined : ownerAccountId), sessionId, linkedAtMs,
        displayPath: projectTriageDisplayTextV1(task.title).value || task.id });
    }
  }
  const unavailableRefs = list.unavailableTasks?.map(task => internalTaskLocalRefV1(task.taskId,
    task.ownerAccountId === list.scope.accountId ? undefined : task.ownerAccountId)) ?? [];
  return unavailableRefs.length === 0 ? { kind: 'complete', links } : { kind: 'partial', links, unavailableRefs };
}

/** Join the Task owner's saved lead and visible parent edges from the admitted inventory. */
export function projectInternalTaskSessionWorkRefs(list: TaskList, sessionIds: ReadonlySet<string>,
  workLinks?: readonly TriageEntryRefV1[]): readonly TriageEntryRefV1[] {
  const selected = new Set<Task>();
  const pending: Task[] = [];
  for (const task of list.todos) {
    const { assignedSessionId } = internalTaskSessionLinks(task, list.scope);
    const assignedHere = assignedSessionId !== undefined && sessionIds.has(assignedSessionId);
    const savedLeadSessionId = workLinks === undefined ? undefined : readSavedLeadSessionId(task);
    const savedLeadHere = savedLeadSessionId !== undefined && sessionIds.has(savedLeadSessionId);
    if (assignedHere || savedLeadHere) selected.add(task);
    if (workLinks !== undefined && task.group && (savedLeadHere || (assignedHere && "canChooseSavedLead" in task && task.canChooseSavedLead === true))) {
      pending.push(task);
    }
  }
  if (pending.length > 0) {
    const children = indexChildren(list, list.todos);
    const reached = new Set(pending);
    while (pending.length > 0) {
      const parent = pending.pop()!;
      for (const child of children.get(taskKey(parent.id, ownerOf(parent, list)))?.tasks ?? []) {
        if (reached.has(child)) continue;
        reached.add(child);
        pending.push(child);
        if (workLinks !== undefined || !child.group) selected.add(child);
      }
    }
  }
  const viewer = list.scope.accountId;
  const ordered = workLinks === undefined ? selected : orderSessionWorkTasks(list, selected, workLinks);
  return [...ordered].map(task => taskRef(task.id, ownerOf(task, list), viewer));
}

function orderSessionWorkTasks(list: TaskList, selected: Set<Task>, links: readonly TriageEntryRefV1[]): readonly Task[] {
  if (selected.size === 0 && !links.some(isInternalTaskReferenceV1)) return [];
  const viewer = list.scope.accountId;
  const byKey = new Map(list.todos.map(task => [taskKey(task.id, ownerOf(task, list)), task]));
  for (const link of links) {
    if (!isInternalTaskReferenceV1(link)) continue;
    const owner = internalTaskOwnerAccountIdV1(link, viewer);
    const task = owner === null ? undefined : byKey.get(taskKey(link.entryId, owner));
    if (task !== undefined) selected.add(task);
  }
  if (selected.size < 2) return [...selected];

  const parentOf = (task: Task) => task.parentId === undefined ? undefined : byKey.get(taskKey(task.parentId, ownerOf(task, list)));
  const ancestors = new Set<Task>();
  for (const task of selected) {
    for (let member: Task | undefined = task; member !== undefined && !ancestors.has(member); member = parentOf(member)) {
      ancestors.add(member);
    }
  }
  const ordered = orderInternalJobTasks(list, [...ancestors]);
  const children = new Map<Task | undefined, Task[]>();
  for (const task of ordered) {
    const parent = parentOf(task);
    const siblings = children.get(parent);
    if (siblings === undefined) children.set(parent, [task]);
    else siblings.push(task);
  }
  // Walk visible phases before their own pieces, even when only their pieces were linked.
  const result: Task[] = [];
  const pending = [...(children.get(undefined) ?? [])].reverse();
  while (pending.length > 0) {
    const task = pending.pop()!;
    if (selected.delete(task)) result.push(task);
    const nested = children.get(task) ?? [];
    for (let i = nested.length - 1; i >= 0; i--) pending.push(nested[i]!);
  }
  // Retain readable pieces even when historical parent edges form a cycle.
  if (selected.size > 0) for (const task of ordered) if (selected.has(task)) result.push(task);
  return result;
}

export function internalTaskSessionLinks(task: Task, scope: TaskList['scope']): Readonly<{
  links: ReadonlyMap<string, number>;
  /** The Session that took it. */
  takenBySessionId?: string;
  /** A worker returned it or handed it over, even if a newer one has taken it. */
  hasEarlierWork?: true;
  /** Given to this Session, which has not taken it. It names the Session and says nothing about the Task's progress. */
  assignedSessionId?: string;
}> {
  const links = new Map<string, number>();
  const ownerAccountId = task.ownerAccountId ?? scope.accountId;
  for (const [key, link] of Object.entries(task.linkedSessions ?? {})) {
    // The Session owner decides access. A legacy bare link only names a Session in the Task owner's Home.
    if (link.session !== undefined ? link.session.serverId !== scope.serverId : ownerAccountId !== scope.accountId) continue;
    const id = link.session?.sessionId ?? key;
    if (!links.has(id)) links.set(id, link.linkedAt);
  }
  const { takenBySessionId, hasEarlierWork } = readInternalTaskStatusFacts(task);
  if (takenBySessionId !== undefined && !links.has(takenBySessionId)) links.set(takenBySessionId, task.claimedAt!);
  const returnedBy = task.lastReturned?.by;
  if (ownerAccountId === scope.accountId && takenBySessionId === undefined && returnedBy !== undefined && returnedBy.runId === undefined
    && !links.has(returnedBy.sessionId)) links.set(returnedBy.sessionId, task.updatedAt);
  // Finishing a held Task by hand ends the hold without a return. Its last worker is then only named by the assignee.
  const lastWorker = task.assignee?.kind === 'session' && task.group !== true ? task.assignee.sessionId : undefined;
  if (ownerAccountId === scope.accountId && takenBySessionId === undefined && hasEarlierWork && lastWorker !== undefined
    && lastWorker !== returnedBy?.sessionId && !links.has(lastWorker)) links.set(lastWorker, task.updatedAt);
  return { links, ...(takenBySessionId === undefined ? {} : { takenBySessionId }),
    ...(hasEarlierWork === undefined ? {} : { hasEarlierWork }),
    ...(task.assignee?.kind === 'session' && !links.has(task.assignee.sessionId)
      ? { assignedSessionId: task.assignee.sessionId } : {}) };
}
