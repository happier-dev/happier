import { PIECE_GROUP_ORDER, isFinishedTaskFlowState, projectTaskFlow, resolvePieceGroup, type PieceGroup, type PieceGroupInput } from '@happier-dev/plugin-ui/components';
import { readTaskBlockerAddressV1 } from '@happier-dev/plugin-sdk/events';
import { readBundledPlanAgentKindV1, readTodoReturnAcceptanceV1, validateTodoGraphV1 } from '@happier-dev/plugin-sdk/protocol';
import { projectTriageDisplayTextV1, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { internalTaskOwnerAccountIdV1, isInternalTaskReferenceV1 } from '../../../internalTasks/identity.js';
import type { TriageReleasedTaskClaimV1 } from '../../../internalTasks/listProjection.js';
import { internalTaskBlockerRef, internalTaskRef, internalTaskSessionLinks, orderInternalJobTasks, type TaskList } from '../../../internalTasks/source.js';
import { triageEntryRowKey } from '../../../projection/listWindow.js';

type Task = TaskList['todos'][number];

export const TRIAGE_JOB_GROUP_ORDER = [...PIECE_GROUP_ORDER, 'backlog'] as const;
export type TriageJobGroup = (typeof TRIAGE_JOB_GROUP_ORDER)[number];

/** Backlog uses the existing quiet mark for work nobody has begun. */
export function triageJobGroupMark(group: TriageJobGroup): PieceGroup {
  return group === 'backlog' ? 'waiting' : group;
}

export function isFinishedTriageJobGroup(group: TriageJobGroup): boolean {
  return isFinishedTaskFlowState(triageJobGroupMark(group));
}
type JobClaim = Omit<TriageReleasedTaskClaimV1, 'reason' | 'workflowStep'>;

export type TriageJobActivity = Readonly<Pick<PieceGroupInput, 'running' | 'questionWaiting' | 'lastAttempt' | 'held' | 'atRest' | 'sessionLoading'> & {
  releasedClaim?: TriageReleasedTaskClaimV1;
}>;
export type TriageJobWait = Readonly<{ kind: 'outside'; ref: TriageEntryRefV1 }> | Readonly<{ kind: 'unreadable' }>;
export type TriageJobTask = Readonly<{
  key: string;
  ref: TriageEntryRefV1;
  title: string;
  outsideRef?: Task['about'];
  state: Task['state'];
  readiness?: Task['readiness'];
  assignee?: Task['assignee'];
  dueAt?: number;
  version?: number;
  access?: Task['access'];
  startWorkspaceRefId?: Task['startWorkspaceRefId'];
  groupTask?: true;
  /** Which returned edition waits for a yes, or what it waits for instead. */
  acceptance?: ReturnType<typeof readTodoReturnAcceptanceV1>;
  /** What came back, in the agent's own words. */
  report?: string;
  results?: Task['results'];
  runLink?: Task['runLink'];
  /** When it was finished. */
  completedAt?: number;
  /** The Session that made the job; only its owner is told. */
  leadSessionId?: string;
  blockers: readonly TriageEntryRefV1[];
}>;
function isUnfinished(state: Task['state']): boolean {
  return state !== 'completed' && state !== 'canceled';
}

type JobEdges = Readonly<{ after: readonly string[]; before: readonly string[]; waitsFor: readonly TriageJobWait[] }>;
export type TriageJobPiece = TriageJobTask & JobEdges & Readonly<{
  group: TriageJobGroup;
  phaseKey: string;
  column: number;
  heldCount: number;
  /** Null when the viewer cannot establish complete membership. */
  childCount: number | null;
  linkedSessionIds: readonly string[];
  /** The Session that took it; the other linked ones only belong to it. */
  takenBySessionId?: string;
  claim?: JobClaim;
  releasedClaim?: TriageReleasedTaskClaimV1;
  sessionLoading?: true;
  /** A worker returned it or handed it over. */
  hasEarlierWork?: true;
  /** Given to this Session, which has not taken it yet. */
  assignedSessionId?: string;
}>;
type JobProgress = Readonly<{
  pieces: readonly TriageJobPiece[];
  /** A phase's summary includes its nested Tasks, drawn from the job's own rows. */
  readProgressPieces?: () => readonly TriageJobPiece[];
}>;

export function readTriageJobProgressPieces(job: JobProgress): readonly TriageJobPiece[] {
  return job.readProgressPieces?.() ?? job.pieces;
}

export type TriageJobPhase = JobProgress & JobEdges & Readonly<{
  key: string;
  task: TriageJobTask | null;
  parentKey?: string;
  questionWaiting?: true;
}>;
export type TriageJobModel = JobProgress & Readonly<{
  root: TriageJobTask;
  phases: readonly TriageJobPhase[];
  childPhases: readonly TriageJobPhase[];
  counts: Readonly<Record<TriageJobGroup, number>>;
  complete: boolean;
  /** Visible descendants of an opened phase, including groups and their own returns. */
  readPhaseMembers?: () => readonly TriageJobTask[];
  canReadPhaseBlocker?: (ref: TriageEntryRefV1) => boolean;
  readPhaseRecipe?: (key: string) => Readonly<{ title: string; howTested?: string; agent?: ReturnType<typeof readBundledPlanAgentKindV1>;
    completedBy?: { accountId: string; name?: string | null } }>;
}>;
/** A phase brings the returned Task that holds the most up to the top. */
export function selectTriagePhaseTopReturn(model: TriageJobModel): TriageJobPiece | undefined {
  let top: TriageJobPiece | undefined;
  for (const piece of model.pieces) {
    if (piece.group === 'ready_for_review' && (top === undefined || piece.heldCount > top.heldCount)) top = piece;
  }
  return top;
}

/** The owner's order contains unfinished Tasks, so finished and synthetic phases cannot be anchors. */
export function phaseNeighbours(model: TriageJobModel, phaseKey: string): { before: TriageJobPhase | null; after: TriageJobPhase | null } {
  const parentKey = model.phases.find(phase => phase.key === phaseKey)?.parentKey;
  const reorderable = model.phases.filter(phase => phase.parentKey === parentKey && phase.task !== null && isUnfinished(phase.task.state));
  const index = reorderable.findIndex(phase => phase.key === phaseKey);
  return index < 0 ? { before: null, after: null } : {
    before: reorderable[index - 1] ?? null, after: reorderable[index + 1] ?? null,
  };
}

type Row = { task: Task; ref: TriageEntryRefV1; key: string; group?: true; children: Row[]; parent?: Row };
type Node = { row: Row; phaseKey: string; group: TriageJobGroup | null; column: number; after: readonly string[]; before: readonly string[]; waitsFor: TriageJobWait[]; blockers: TriageEntryRefV1[] };
type ProjectedGraph = ReadonlyMap<string, { before: readonly string[]; after: readonly string[]; piece: boolean }>;
type FlowRefusal = 'task_dependency_cycle' | 'task_blocker_added_after_start';
const previewConnections = new WeakMap<TriageJobModel, (from: string, to: string) => FlowRefusal | null>();
const EMPTY_TASK_FLOW = projectTaskFlow([]);
const taskFlows = new WeakMap<TriageJobModel, ReturnType<typeof projectTaskFlow>>();
const priorGraphs = new WeakMap<TriageJobModel, ProjectedGraph>();
const NO_LINKS: readonly string[] = [];

type JobOptions = Readonly<{ previous?: TriageJobModel; activity?: ReadonlyMap<string, TriageJobActivity> }>;
export type TriageJobContext = Readonly<{
  /** The opened Task as these models name it: a shared link addresses the same Task by its owner's Account. */
  key: string | null;
  task: TriageJobTask | null;
  model: TriageJobModel | null;
  parent: TriageJobModel | null;
  /** The whole job this Task is a piece of, for what waits for it; `null` for a job, a phase or a Task of its own. */
  job: TriageJobModel | null;
  path: readonly TriageJobTask[];
  readParentKeys: (() => ReadonlySet<string>) | null;
  unfinishedDescendantIds: readonly string[];
}>;

export const EMPTY_TRIAGE_JOB_CONTEXT: TriageJobContext = {
  key: null, task: null, model: null, parent: null, job: null, path: [], readParentKeys: null, unfinishedDescendantIds: [],
};

/** So few Tasks, and no phase between them, that the list below already says everything at a glance. */
export function isShortTriageJob(model: TriageJobModel): boolean {
  return model.pieces.length <= 8 && model.phases.every(phase => phase.task === null);
}

function keysEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((key, index) => key === right[index]);
}

function statusEqual(left: Task['assignee'] | Task['readiness'] | JobClaim | TriageReleasedTaskClaimV1 | Task['attemptBinding'], right: typeof left): boolean {
  // These are small, schema-owned JSON records (neither includes a Task body).
  return JSON.stringify(left) === JSON.stringify(right);
}

export function localRefKey(ref: TriageEntryRefV1, viewer: string): string {
  const owner = internalTaskOwnerAccountIdV1(ref, viewer);
  return triageEntryRowKey(owner === null ? ref : internalTaskRef(ref.entryId, owner, viewer));
}

function projectTask(row: Row, blockers: readonly TriageEntryRefV1[]): TriageJobTask {
  const { task, ref, key } = row;
  return { key, ref, title: projectTriageDisplayTextV1(task.title).value || task.id, state: task.state,
    ...(task.about === undefined ? {} : { outsideRef: task.about }),
    readiness: task.readiness, dueAt: task.dueAt, version: task.version, access: task.access, groupTask: row.group, blockers,
    ...(task.startWorkspaceRefId === undefined ? {} : { startWorkspaceRefId: task.startWorkspaceRefId }),
    ...(task.state === 'ready_for_review' ? { acceptance: readTodoReturnAcceptanceV1(task), runLink: task.runLink } : {}),
    ...(task.state === 'ready_for_review' || task.state === 'completed' ? { report: task.report?.trim() || undefined, results: task.results } : {}),
    ...(task.state === 'completed' && task.completedAt !== undefined ? { completedAt: task.completedAt } : {}),
    ...(task.savedLeadSessionId === undefined ? {} : { leadSessionId: task.savedLeadSessionId }),
    assignee: task.assignee ?? (task.owner === undefined ? undefined : { kind: 'person', accountId: task.owner }) };
}

function heldCount(graph: ProjectedGraph, from: string): number {
  const reached = new Set([from]);
  const pending = [from];
  let total = 0;
  while (pending.length > 0) {
    for (const key of graph.get(pending.pop()!)?.before ?? []) {
      if (reached.has(key)) continue;
      reached.add(key);
      if (graph.get(key)?.piece) total += 1;
      pending.push(key);
    }
  }
  return total;
}

function affectedHeldCounts(previous: ProjectedGraph | undefined, next: ProjectedGraph): ReadonlySet<string> {
  const affected = new Set<string>();
  if (previous === undefined) return affected;
  const queue: string[] = [];
  function add(key: string) {
    if (affected.has(key)) return;
    affected.add(key);
    queue.push(key);
  }
  for (const [key, node] of next) {
    const old = previous.get(key);
    if (old?.piece !== node.piece || !keysEqual(old.before, node.before)) add(key);
  }
  for (const key of previous.keys()) if (!next.has(key)) add(key);
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const key = queue[cursor]!;
    for (const blocker of previous.get(key)?.after ?? []) add(blocker);
    for (const blocker of next.get(key)?.after ?? []) add(blocker);
  }
  return affected;
}

export function jobInventoryTaskKey(task: Task, viewer: string): string {
  return triageEntryRowKey(internalTaskRef(task.id, task.ownerAccountId ?? viewer, viewer));
}

/** Where a Task stands: the job it belongs to and, for a phase whose Tasks can all be seen, how many it holds. */
export type TriageTaskPlaceV1 = Readonly<{ job: string; ref: TriageEntryRefV1; phase: boolean; tasks: number | null }>;

const indexed = new WeakMap<TaskList, ReturnType<typeof indexTasks>>();

/** `null` for a Task that stands by itself or is a job, and while its list is not known. */
export function readTriageTaskPlaceV1(list: TaskList | undefined, opened: TriageEntryRefV1): TriageTaskPlaceV1 | null {
  if (list === undefined || !isInternalTaskReferenceV1(opened)) return null;
  const viewer = list.scope.accountId;
  let rows = indexed.get(list);
  if (rows === undefined) indexed.set(list, rows = indexTasks(list));
  const row = rows.get(localRefKey(opened, viewer));
  const seen = new Set<Row>();
  let job = row?.parent;
  while (job?.parent !== undefined && !seen.has(job)) {
    seen.add(job);
    job = job.parent;
  }
  if (row === undefined || job === undefined || job === row) return null;
  const owner = row.task.ownerAccountId ?? viewer;
  const complete = owner === viewer && !list.unavailableTasks?.some(task => task.ownerAccountId === owner);
  return { job: job.task.title, ref: internalTaskRef(job.task.id, job.task.ownerAccountId ?? viewer, viewer), phase: row.group === true, tasks: row.group === true && complete ? visitJobPieces(row) : null };
}

export function countJobTaskWaiters(list: TaskList, key: string): number {
  const viewer = list.scope.accountId;
  return list.todos.filter(task => task.blockedBy?.some(blocker =>
    triageEntryRowKey(internalTaskBlockerRef(blocker, task.ownerAccountId ?? viewer, viewer)) === key)).length;
}

/** Project the places of the visible rows while the write waits. The authoritative read supplies readiness. */
export function projectJobInventoryRemoval(list: TaskList, removed: readonly string[]): TaskList {
  const viewer = list.scope.accountId;
  const byKey = new Map(list.todos.map(task => [jobInventoryTaskKey(task, viewer), task]));
  const hidden = new Set(removed);
  return { ...list, todos: list.todos.flatMap(task => {
    if (hidden.has(jobInventoryTaskKey(task, viewer))) return [];
    const owner = task.ownerAccountId ?? viewer;
    let parentId = task.parentId;
    let hold = task.hold;
    while (parentId !== undefined) {
      const parentKey = triageEntryRowKey(internalTaskRef(parentId, owner, viewer));
      const parent = byKey.get(parentKey);
      if (!hidden.has(parentKey) || parent === undefined) break;
      parentId = parent.parentId;
      hold ??= parent.hold;
    }
    const blockedBy = task.blockedBy?.filter(blocker =>
      !hidden.has(triageEntryRowKey(internalTaskBlockerRef(blocker, owner, viewer))));
    if (parentId === task.parentId && blockedBy?.length === task.blockedBy?.length) return [task];
    // The deletion rewrites this Task too, so the version read before it is no longer one to compare with.
    const { parentId: _parent, version: _version, ...fields } = task;
    return [{ ...fields, ...(parentId === undefined ? {} : { parentId }), ...(hold === undefined ? {} : { hold }),
      ...(blockedBy === undefined ? {} : { blockedBy }) }];
  }) };
}

function indexTasks(list: TaskList) {
  const viewer = list.scope.accountId;
  const rows = new Map<string, Row>();
  for (const task of orderInternalJobTasks(list, list.todos)) {
    const ref = internalTaskRef(task.id, task.ownerAccountId ?? viewer, viewer);
    const key = triageEntryRowKey(ref);
    const group = 'group' in task && task.group === true ? true : undefined;
    rows.set(key, { task, ref, key, group, children: [] });
  }
  for (const row of rows.values()) {
    if (row.task.parentId === undefined) continue;
    const parentKey = triageEntryRowKey(internalTaskRef(row.task.parentId, row.task.ownerAccountId ?? viewer, viewer));
    row.parent = rows.get(parentKey);
    row.parent?.children.push(row);
  }
  return rows;
}

/** Fold the authorized inventory once. Exact transitive counts run when requested. */
export function buildTriageJob(list: TaskList, opened: TriageEntryRefV1, options: JobOptions = {}): TriageJobModel | null {
  const viewer = list.scope.accountId;
  if (!isInternalTaskReferenceV1(opened)) return null;
  const rows = indexTasks(list);
  const root = rows.get(localRefKey(opened, viewer));
  return root === undefined ? null : projectJob(list, rows, root, options);
}

function* jobDescendants(root: Row): Iterable<Row> {
  const queue = [...root.children];
  const seen = new Set([root]);
  for (const row of queue) {
    if (seen.has(row)) continue;
    seen.add(row);
    yield row;
    queue.push(...row.children);
  }
}

export function buildTriageJobContext(list: TaskList, opened: TriageEntryRefV1,
  options: Readonly<{ previous?: TriageJobContext; activity?: JobOptions['activity'] }> = {}): TriageJobContext {
  const viewer = list.scope.accountId;
  const rows = indexTasks(list);
  const root = isInternalTaskReferenceV1(opened) ? rows.get(localRefKey(opened, viewer)) : undefined;
  if (root === undefined) return EMPTY_TRIAGE_JOB_CONTEXT;
  const unfinishedDescendantIds: string[] = [];
  for (const child of jobDescendants(root)) {
    if (isUnfinished(child.task.state)) unfinishedDescendantIds.push(child.task.id);
  }

  const path: TriageJobTask[] = [];
  const seen = new Set([root.key]);
  let outermost: Row | undefined;
  for (let ancestor = root.parent; ancestor !== undefined && !seen.has(ancestor.key); ancestor = ancestor.parent) {
    seen.add(ancestor.key);
    path.push(projectRoot(ancestor, viewer));
    outermost = ancestor;
  }
  let parentKeys: Set<string> | undefined;
  function readParentKeys(): ReadonlySet<string> {
    if (parentKeys !== undefined) return parentKeys;
    parentKeys = new Set();
    // Start at known roots. Unreadable links and cycles have no known path from a root.
    const candidates = [...rows.values()].filter(row => row.task.parentId === undefined);
    for (let cursor = 0; cursor < candidates.length; cursor += 1) {
      const candidate = candidates[cursor]!;
      if (candidate === root) continue;
      parentKeys.add(candidate.key);
      for (const child of candidate.children) candidates.push(child);
    }
    return parentKeys;
  }
  return {
    key: root.key,
    task: projectRoot(root, viewer),
    model: projectJob(list, rows, root, { previous: options.previous?.model ?? undefined, activity: options.activity }),
    parent: root.group === true && root.parent !== undefined
      ? projectJob(list, rows, root.parent, { previous: options.previous?.parent ?? undefined, activity: options.activity })
      : null,
    job: root.group !== true && outermost !== undefined
      ? projectJob(list, rows, outermost, { previous: options.previous?.job ?? undefined, activity: options.activity })
      : null,
    path: path.reverse(),
    readParentKeys,
    unfinishedDescendantIds,
  };
}

function projectRoot(root: Row, viewer: string): TriageJobTask {
  const owner = root.task.ownerAccountId ?? viewer;
  return projectTask(root, (root.task.blockedBy ?? []).map(ref => internalTaskBlockerRef(ref, owner, viewer)));
}

type JobPieceVisitor = Readonly<{
  piece(row: Row, group: TriageJobGroup): void;
  openPhase(row: Row, start: number): void;
  closePhase(row: Row, end: number): void;
}>;

/** Count and project the same pieces, walking through phases and stopping at ordinary Tasks. */
function visitJobPieces(root: Row, activity?: JobOptions['activity'], visitor?: JobPieceVisitor): number {
  const seen = new Set([root.key]);
  const pending: { row: Row; closing?: true }[] = [];
  let count = 0;
  function visitChildren(parent: Row) {
    for (let index = parent.children.length - 1; index >= 0; index -= 1) {
      pending.push({ row: parent.children[index]! });
    }
  }
  visitChildren(root);
  while (pending.length > 0) {
    const { row, closing } = pending.pop()!;
    if (closing) {
      visitor?.closePhase(row, count);
      continue;
    }
    if (seen.has(row.key)) continue;
    seen.add(row.key);
    if (row.group) {
      if (visitor) {
        visitor.openPhase(row, count);
        pending.push({ row, closing: true });
      }
      visitChildren(row);
      continue;
    }
    const current = activity?.get(row.key);
    const resolvedGroup = resolvePieceGroup({
      state: row.task.state, readiness: row.task.readiness, ...current,
      lastAttempt: row.task.state === 'completed' ? undefined : current?.lastAttempt,
    });
    if (resolvedGroup === null) continue;
    const group = row.task.state === 'backlog' && resolvedGroup === 'waiting' ? 'backlog' : resolvedGroup;
    count += 1;
    visitor?.piece(row, group);
  }
  return count;
}

function projectJob(list: TaskList, rows: ReadonlyMap<string, Row>, root: Row, options: JobOptions): TriageJobModel | null {
  if (root.children.length === 0) return null;
  const viewer = list.scope.accountId;
  const owner = root.task.ownerAccountId ?? viewer;
  const complete = owner === viewer && !list.unavailableTasks?.some(task => task.ownerAccountId === owner);
  const directKey = root.key;
  const nodes = new Map<string, Node>();
  const pieceNodes: Node[] = [];
  const phaseRanges = new Map<Row, { start: number; end: number }>();
  function addNode(row: Row, phaseKey: string, group: TriageJobGroup | null): Node {
    const node: Node = { row, phaseKey, group, after: [], before: [], waitsFor: [], blockers: [], column: 0 };
    nodes.set(row.key, node);
    return node;
  }
  visitJobPieces(root, options.activity, {
    piece(row, group) {
      pieceNodes.push(addNode(row, row.parent?.key ?? directKey, group));
    },
    openPhase(row, start) {
      addNode(row, row.key, null);
      phaseRanges.set(row, { start, end: start });
    },
    closePhase(row, end) {
      phaseRanges.get(row)!.end = end;
    },
  });

  for (const node of nodes.values()) {
    const seen = new Set<string>();
    for (const blocker of node.row.task.blockedBy ?? []) {
      const ref = internalTaskBlockerRef(blocker, node.row.task.ownerAccountId ?? viewer, viewer);
      const key = localRefKey(ref, viewer);
      if (seen.has(key)) continue;
      seen.add(key);
      node.blockers.push(ref);
      if (!nodes.has(key)) {
        if (isInternalTaskReferenceV1(ref) && !rows.has(key)) node.waitsFor.push({ kind: 'unreadable' });
        else node.waitsFor.push({ kind: 'outside', ref });
      }
    }
  }

  const flow = projectTaskFlow([...nodes.values()].map(({ row, phaseKey, group, blockers }) => ({
    id: row.key,
    ...(group === null ? { group: true } : {
      state: triageJobGroupMark(group), ...(phaseKey === directKey ? {} : { parentId: phaseKey }),
    }),
    blockedBy: blockers.map(ref => localRefKey(ref, viewer)),
  })));
  for (const [key, node] of nodes) {
    node.after = flow.before.get(key) ?? NO_LINKS;
    node.before = flow.behind.get(key) ?? NO_LINKS;
    node.column = flow.columns.get(key) ?? 0;
  }

  const previous = options.previous?.root.key === root.key ? options.previous : undefined;
  const previousGraph = previous === undefined ? undefined : priorGraphs.get(previous);
  const graph = new Map([...nodes].map(([key, node]) => [key, { before: node.before, after: node.after, piece: node.group !== null }]));
  const affectedCounts = affectedHeldCounts(previousGraph, graph);
  const previousPieces = new Map(previous?.pieces.map(piece => [piece.key, piece]));
  const counts = Object.fromEntries(TRIAGE_JOB_GROUP_ORDER.map(group => [group, 0])) as Record<TriageJobGroup, number>;
  const pieces: TriageJobPiece[] = [];
  const byPhase = new Map<string, TriageJobPiece[]>();
  for (const node of pieceNodes) {
    const task = projectTask(node.row, node.blockers);
    const group = node.group!;
    const childCount = complete ? node.row.children.length : null;
    const { links, assignedSessionId, takenBySessionId, hasEarlierWork } = internalTaskSessionLinks(node.row.task, list.scope);
    const linkedSessionIds = links.size === 0 ? NO_LINKS : [...links.keys()];
    const { attemptBinding, claimedAt } = node.row.task;
    const claim = task.state === 'started' && task.version !== undefined && attemptBinding !== undefined
      && attemptBinding.sessionId === takenBySessionId ? { attemptBinding, claimedAt, version: task.version } : undefined;
    const activity = options.activity?.get(task.key);
    const sessionLoading = activity?.sessionLoading;
    const release = activity?.releasedClaim;
    const releasedClaim = release?.version === claim?.version && statusEqual(release?.attemptBinding, claim?.attemptBinding)
      ? release : undefined;
    const prior = previousPieces.get(task.key);
    let count: number | undefined;
    const piece = prior !== undefined && !affectedCounts.has(task.key)
      && (prior.outsideRef === task.outsideRef || (prior.outsideRef !== undefined && task.outsideRef !== undefined
        && triageEntryRowKey(prior.outsideRef) === triageEntryRowKey(task.outsideRef)))
      && prior.title === task.title && prior.state === task.state && prior.version === task.version
      && prior.dueAt === task.dueAt && prior.access === task.access && prior.childCount === childCount
      && prior.startWorkspaceRefId === task.startWorkspaceRefId
      && prior.group === group && prior.phaseKey === node.phaseKey && prior.column === node.column
      && statusEqual(prior.assignee, task.assignee) && statusEqual(prior.readiness, task.readiness)
      && keysEqual(prior.after, node.after) && keysEqual(prior.before, node.before)
      && keysEqual(prior.linkedSessionIds, linkedSessionIds) && prior.assignedSessionId === assignedSessionId
      && prior.takenBySessionId === takenBySessionId && prior.sessionLoading === sessionLoading && prior.hasEarlierWork === hasEarlierWork
      && statusEqual(prior.claim, claim) && statusEqual(prior.releasedClaim, releasedClaim)
      && keysEqual(prior.blockers.map(triageEntryRowKey), task.blockers.map(triageEntryRowKey))
      && JSON.stringify(prior.waitsFor) === JSON.stringify(node.waitsFor)
      ? prior : { ...task, group, phaseKey: node.phaseKey, column: node.column, childCount, linkedSessionIds,
        ...(assignedSessionId === undefined ? {} : { assignedSessionId }),
        ...(takenBySessionId === undefined ? {} : { takenBySessionId }),
        ...(claim === undefined ? {} : { claim }),
        ...(releasedClaim === undefined ? {} : { releasedClaim }),
        ...(sessionLoading === undefined ? {} : { sessionLoading }),
        ...(hasEarlierWork === undefined ? {} : { hasEarlierWork }),
        after: node.after, before: node.before, waitsFor: node.waitsFor,
        get heldCount() { return count ??= heldCount(graph, task.key); } };
    counts[group] += 1;
    pieces.push(piece);
    const phase = byPhase.get(piece.phaseKey);
    if (phase === undefined) byPhase.set(piece.phaseKey, [piece]);
    else phase.push(piece);
  }

  const phases: TriageJobPhase[] = [];
  for (const [row, { start, end }] of phaseRanges) {
    const node = nodes.get(row.key)!;
    const direct = byPhase.get(row.key) ?? [];
    let progressPieces: readonly TriageJobPiece[] | undefined;
    phases.push({
      key: row.key, task: projectTask(row, node.blockers), pieces: direct,
      parentKey: row.parent === root ? undefined : row.parent?.key,
      ...(end - start === direct.length ? {} : { readProgressPieces: () => progressPieces ??= pieces.slice(start, end) }),
      ...(options.activity?.get(row.key)?.questionWaiting === true ? { questionWaiting: true } : {}),
      after: node.after, before: node.before, waitsFor: node.waitsFor,
    });
  }
  const direct = byPhase.get(directKey);
  if (direct !== undefined) phases.push({ key: directKey, task: null, pieces: direct, after: [], before: [], waitsFor: [] });
  const result: TriageJobModel = {
    root: projectRoot(root, viewer),
    phases, childPhases: phases.filter(phase => phase.parentKey === undefined), pieces, counts, complete,
    ...(root.group === true && root.parent !== undefined
      ? {
        readPhaseMembers: () => Array.from(jobDescendants(root), row => projectRoot(row, viewer)),
        ...(complete ? {
          canReadPhaseBlocker: (ref: TriageEntryRefV1) => rows.has(localRefKey(ref, viewer)),
          readPhaseRecipe: (key: string) => {
            const task = rows.get(key)!.task;
            const actor = task.state === 'completed' && task.completedBy?.kind === 'person' ? task.completedBy.accountId : undefined;
            const name = actor === viewer ? null : actor === (task.ownerAccountId ?? viewer) ? task.ownerDisplayName ?? undefined : undefined;
            return { title: task.title, howTested: task.howTested, agent: readBundledPlanAgentKindV1(task.planWorker?.agent),
              ...(actor === undefined ? {} : { completedBy: { accountId: actor, name } }),
            };
          },
        } : {}),
      }
      : {}),
  };
  if (complete) previewConnections.set(result, (from, to) => {
    const source = rows.get(from);
    const target = rows.get(to);
    if (!source || !target) return null;
    const existing = [];
    for (const { task, parent } of rows.values()) {
      const accountId = task.ownerAccountId ?? viewer;
      // The writer can see dependencies that an incomplete inventory omits.
      if ((task.parentId !== undefined && parent === undefined) || task.blockedBy?.some(blocker => {
        const address = readTaskBlockerAddressV1(blocker, accountId);
        return address !== null && !rows.has(localRefKey(internalTaskRef(address.taskId, address.ownerAccountId, viewer), viewer));
      })) return null;
      existing.push({ ownerAccountId: accountId, todo: task });
    }
    const proposed = { ...target.task, blockedBy: [...target.task.blockedBy ?? [], source.ref] };
    const refusal = validateTodoGraphV1(existing, [{ ownerAccountId: target.task.ownerAccountId ?? viewer, todo: proposed }]);
    return refusal?.reason === 'task_dependency_cycle' || refusal?.reason === 'task_blocker_added_after_start' ? refusal.reason : null;
  });
  taskFlows.set(result, flow);
  priorGraphs.set(result, graph);
  return result;
}

export function readTriageJobFlow(model: TriageJobModel) {
  return taskFlows.get(model) ?? EMPTY_TASK_FLOW;
}

export function previewTriageJobConnection(model: TriageJobModel, from: string, to: string): FlowRefusal | null {
  return previewConnections.get(model)?.(from, to) ?? null;
}
