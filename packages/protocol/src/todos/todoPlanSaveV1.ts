import { ACCOUNT_JSON_KV_PREFIXES } from '../account/accountJsonKv.js';
import { z } from '../zodRuntimePolicy.js';
import type { InternalTaskPlanChangedSchema, InternalTaskPlanCreateAppliedSchema, InternalTaskPlanCreateInputSchema, InternalTaskScope } from '../actions/internalTaskActions.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { readRecord } from '../inputs/inputRecords.js';
import { retainStoredFields } from '../json/retainStoredFields.js';
import { replaceStoredObject } from '../json/storedReadSchema.js';
import { sameTriageEntryReference } from '../tasks/entryRefV1.js';
import type { WorkflowInvocationPathV1 } from '../workflows/workflowInvocationPathV1.js';
import type { TaskResourceAddressV1 } from './taskResourceV1.js';
import { findTodoJobIssueMatchesV1, readTodoReadinessGraphV1 } from './todoReadinessGraphV1.js';
import { TaskResourceClientErrorV1, type OpenedTaskResourceV1, type TaskResourceClientV1 } from './taskResourceClientV1.js';
import type { AccountJsonKvCollectionPort } from './todoActionOperationsV1.js';
import { bindTodoClaimV1, canChooseTodoPlanAgentV1, createTodoItemV1, isTodoBlockerFinishedV1, matchesTodoTakeIdentityV1, readTodoResponsibleAccountIdV1, transitionTodoClaimV1, type TodoClaimAttemptBindingV1, hasTodoEarlierWorkV1, rememberTodoWorker, resolveTodoStateV1, sameTodoAttempt, selectTodoOutsideTakeV1, transitionTodoItemV1, TodoIndexV1StoredSchema, TodoItemV1StoredSchema, type TodoItemV1, type TodoWorkflowPlanOriginV1 } from './todoSessionLinkV1.js';

type SessionPlan = z.infer<typeof InternalTaskPlanCreateInputSchema>['plan'];
type TodoPlan = Omit<SessionPlan, 'sessionId' | 'source'> & (
  | Pick<SessionPlan, 'sessionId' | 'source'> & { workflow?: never }
  | { workflow: TodoWorkflowPlanOriginV1; sessionId?: never; source?: never }
);
type Applied = z.infer<typeof InternalTaskPlanCreateAppliedSchema>;
type Changed = z.infer<typeof InternalTaskPlanChangedSchema>;
type ReferenceRefusal = { reason: 'task_plan_reference_missing'; taskId: string; referencedTaskId: string };
type TodoPlanSaveOutput = Applied | Changed | { status: 'refused' | 'uncertain'; reason: string }
  | { status: 'task_choices'; planTaskId: string; choices: { task: TaskResourceAddressV1; title: string }[] }
  | ({ status: 'refused' } & (ReferenceRefusal | { reason: 'task_has_discussion'; taskId: string }));

const LOOK_UP_IDS_PER_REQUEST = 50;

/** Canonical saved-work name for a Run, shared by every Task save surface. */
export function savedWorkRunNameV1(runId: string): string {
  return `run:${runId}`;
}
const WORKFLOW_PART_PREFIX = 'workflow_item:';
export function savedWorkWorkflowPartNameV1(runId: string, path: WorkflowInvocationPathV1): string {
  return WORKFLOW_PART_PREFIX + JSON.stringify([runId, path.blockId, path.scope]);
}

function readSavedWorkflowRunId(name: string): string | undefined {
  if (!name.startsWith(WORKFLOW_PART_PREFIX)) return undefined;
  try {
    const value: unknown = JSON.parse(name.slice(WORKFLOW_PART_PREFIX.length));
    if (Array.isArray(value) && value.length === 3 && typeof value[0] === 'string') return value[0];
  } catch {
    return undefined;
  }
}

const INDEX_KEY = 'todo.index';
const workSessionKey = (sessionId: string) => digest('work-session', sessionId);
const taskKey = (id: string) => ACCOUNT_JSON_KV_PREFIXES.todo + id;
const digest = (domain: string, value: unknown) =>
  computeCanonicalDomainSeparatedDigest(`happier.task.plan.${domain}.v1`, [JSON.stringify(value)]);
const partId = (rootId: string, kind: string, position: number) => `plan-${computeCanonicalDomainSeparatedDigest(
  'happier.task.plan.part.v1', [rootId, kind, String(position)])}`;
const signature = (kind: string, title: string, details?: string, howTested?: string, about?: TodoItemV1['about'], parts?: readonly string[]) =>
  digest('part-authorship', [kind, title, details ?? null, ...(howTested ? [howTested] : []),
    ...(about === undefined ? [] : [[about.source.pluginId, about.source.localId, about.kindId, about.collisionScope, about.entryId]]),
    ...(parts?.length ? [['parts', ...parts]] : [])]);
const dependencySignature = (todo: Pick<TodoItemV1, 'blockedBy' | 'planWorker'>) =>
  digest('dependencies', [[...new Set((todo.blockedBy ?? []).map(ref => JSON.stringify(ref)))].sort(), todo.planWorker?.baseFromTaskId ?? null]);

const savedPart = z.looseObject({
  id: z.string(), signature: z.string(), dependencies: z.string(), parentId: z.optional(z.string()),
  version: z.int().check(z.minimum(0)), retained: z.optional(z.literal(true)),
});
// The index is private. A grant on the job or a phase must not disclose sibling identities.
const savedPlan = z.looseObject({
  digest: z.string(), nextTask: z.int().check(z.minimum(0)), nextPhase: z.int().check(z.minimum(0)), parts: z.array(savedPart),
  replay: z.optional(z.string()),
});
function readSavedPlan(index: unknown, rootId: string): SavedPlan | undefined {
  const parsed = savedPlan.safeParse(readRecord(readRecord(index).savedPlans)[rootId]);
  return parsed.success ? parsed.data : undefined;
}

/** The account's saved-plan record, rather than the parent link, identifies its authored Tasks. */
export function readTodoSavedPlanPartIds(index: unknown, root: TodoItemV1): ReadonlySet<string> | undefined {
  if (root.planOrigin === undefined) return undefined;
  const saved = readSavedPlan(index, root.id);
  return saved?.digest === root.planOrigin.digest ? new Set(saved.parts.map(part => part.id)) : undefined;
}

type SavedPart = z.infer<typeof savedPart>;
type SavedPlan = z.infer<typeof savedPlan>;
type DraftPart = { kind: 'phase' | 'task'; id: string; signature: string; previous?: SavedPart; todo: TodoItemV1 };

const planRootId = (sessionId: string, kind: string, id: string, copy?: string) =>
  `plan-${computeCanonicalDomainSeparatedDigest('happier.task.plan.root.v1', [sessionId, kind, id, ...(copy === undefined ? [] : [copy])])}`;

export function savedWorkTaskIdV1(sessionId: string, draftId: string): string {
  return planRootId(sessionId, 'session_work', draftId);
}

function applyWorkObservation(todo: TodoItemV1, work: TodoPlan['tasks'][number]['work'], now: number): TodoItemV1 {
  if (work?.state === 'working') {
    return sameTodoAttempt(todo.attemptBinding, work.attempt) ? todo : bindTodoClaimV1(todo, work.attempt, now);
  }
  if (work?.state === 'returned') {
    const { state: _state, attempt, ...result } = work;
    const { sessionId, runId } = attempt;
    const returned = transitionTodoItemV1(todo, 'ready_for_review', now);
    delete returned.runLink;
    return { ...returned, ...result, assignee: { kind: 'session', sessionId },
      settledClaim: { attempt }, ...(runId === undefined ? {} : { runLink: { sessionId, runId } }) };
  }
  return todo;
}

/** The pressing Account uses the same versioned writer as Save Plan, even for private Tasks. */
export async function writeTodoPlanRunPiecesV1({
  scope, port, resources, attempt, change,
}: Readonly<{
  scope: InternalTaskScope;
  port: Pick<AccountJsonKvCollectionPort, 'read'>;
  resources: Pick<TaskResourceClientV1, 'list' | 'savePlanBatch'>;
  attempt: TodoClaimAttemptBindingV1 & { runId: string };
  change: { kind: 'take' | 'give_back'; taskIds: readonly string[] }
    | { kind: 'return'; pieces: readonly { taskId: string; work: Extract<NonNullable<TodoPlan['tasks'][number]['work']>, { state: 'returned' }> }[] };
}>): Promise<readonly string[]> {
  const taskIds = new Set(change.kind === 'return' ? change.pieces.map(({ taskId }) => taskId) : change.taskIds);
  if (taskIds.size === 0) return [];
  const readSelection = async (addresses: readonly TaskResourceAddressV1[]) => {
    const requests = [];
    for (let start = 0; start < addresses.length; start += LOOK_UP_IDS_PER_REQUEST) {
      requests.push(resources.list({ selection: { kind: 'ids', tasks: addresses.slice(start, start + LOOK_UP_IDS_PER_REQUEST) } }));
    }
    const replies = await Promise.all(requests);
    return { rows: replies.flatMap(({ tasks }) => tasks.map(opened => ({ ownerAccountId: opened.resource.ownerAccountId, todo: opened.todo, opened }))),
      unavailable: replies.flatMap(({ unavailableTasks }) => unavailableTasks) };
  };
  const [inventory, index] = await Promise.all([
    readSelection([...taskIds].map(taskId => ({ ownerAccountId: scope.accountId, taskId }))),
    port.read(INDEX_KEY),
  ]);
  const owned = inventory.rows.filter(({ ownerAccountId }) => ownerAccountId === scope.accountId);
  if (change.kind === 'take' && owned.length !== taskIds.size) throw new TaskResourceClientErrorV1('task_content_unavailable');
  const readMembership = async () => {
    const { tasks, unavailableTasks } = await resources.list({ ownerAccountId: scope.accountId });
    return { rows: tasks.map(({ resource, todo }) => ({ ownerAccountId: resource.ownerAccountId, todo })), unavailable: unavailableTasks };
  };
  const graph = change.kind === 'take' ? await readTodoReadinessGraphV1(owned, inventory, scope.accountId, {
    select: readSelection, membership: readMembership,
  }) : undefined;
  const now = Date.now();
  const takeKey = savedWorkRunNameV1(attempt.runId);
  const returns = change.kind === 'return' ? new Map(change.pieces.map(piece => [piece.taskId, piece.work])) : undefined;
  const writes: { todo: TodoItemV1; current: OpenedTaskResourceV1 }[] = [];
  for (const row of owned) {
    const { todo, opened } = row;
    const ours = matchesTodoTakeIdentityV1({ todo, requester: scope.accountId, attempt, key: takeKey });
    if (change.kind === 'take') {
      const state = resolveTodoStateV1(todo);
      if (ours || isTodoBlockerFinishedV1(state) || state === 'ready_for_review') continue;
      if (todo.attemptBinding) throw new TaskResourceClientErrorV1('task_claimed');
      const responsible = readTodoResponsibleAccountIdV1(todo);
      if ((todo.ask && todo.ask.answer === undefined) || (responsible !== undefined && responsible !== scope.accountId)) {
        throw new TaskResourceClientErrorV1('task_claimed');
      }
      const readiness = graph?.takeReadiness(row, taskIds);
      const result = transitionTodoClaimV1(todo, 'started', { kind: 'take', takeKey, attemptBinding: attempt },
        undefined, readiness, now, scope.serverId);
      if (!result.ok) throw new TaskResourceClientErrorV1(result.reason === 'task_not_ready' && readiness?.ready === false
        ? readiness.reason : result.reason);
      // The Run's worker is the attempt binding. Keep the person's original assignment for give-back.
      const { assignee: _worker, ...taken } = result.todo;
      writes.push({ current: opened, todo: { ...taken,
        ...(todo.assignee === undefined ? {} : { assignee: todo.assignee }),
        takeReceipt: { key: takeKey, requester: scope.accountId } } });
    } else if (ours && resolveTodoStateV1(todo) === 'started') {
      const work = returns?.get(todo.id);
      if (work) {
        writes.push({ current: opened, todo: applyWorkObservation(todo, { ...work, attempt }, now) });
      } else if (change.kind === 'give_back') {
        const released = transitionTodoClaimV1(todo, 'unstarted', { kind: 'release', attemptBinding: attempt,
          beforeTake: { takeKey, state: 'backlog', ...(todo.assignee === undefined ? {} : { assignee: todo.assignee }),
            ...(todo.assignee?.kind === 'person' && todo.owner !== undefined ? { owner: todo.owner } : {}) },
        }, undefined, undefined, now, scope.serverId);
        if (!released.ok) throw new TaskResourceClientErrorV1(released.reason);
        writes.push({ current: opened, todo: released.todo });
      }
    }
  }
  if (writes.length === 0) return [];
  const changed = new Set(writes.map(({ todo }) => todo.id));
  const checks = owned.filter(row => !changed.has(row.todo.id))
    .map(({ opened }) => ({ taskId: opened.resource.taskId, expectedVersion: opened.resource.version }));
  const { results } = await resources.savePlanBatch({ root: writes[0]!.current, writes, checks, removals: [], index });
  const written = new Set(results.map(({ key }) => key));
  if (!written.has(INDEX_KEY) || writes.some(({ todo }) => !written.has(taskKey(todo.id)))) {
    throw new TaskResourceClientErrorV1('task_receipt_incomplete', 'uncertain');
  }
  return writes.map(({ todo }) => todo.id);
}

function appendStepParts(notes: string | undefined, parts: readonly string[] | undefined): string | undefined {
  if (!parts?.length) return notes;
  const list = parts.map(part => `- ${part}`).join('\n');
  if (notes === list || notes?.endsWith(`\n\n${list}`)) return notes;
  return notes ? `${notes}\n\n${list}` : list;
}

function addressTodoPlan({ sessionId, source, tasks, milestones, copy, joins, workflow, title, trackerCopy }: TodoPlan) {
  const positions = new Map(tasks.map(({ id }, position) => [id, position]));
  const phasePositions = new Map(milestones?.map(({ id }, position) => [id, position]));
  const authored = tasks.map(task => [
    task.title, task.details ?? null,
    [...new Set(task.blockedBy ?? [])].map(id => positions.get(id)!).sort((a, b) => a - b),
    task.baseFromTaskId === undefined ? null : positions.get(task.baseFromTaskId)!,
    ...(milestones?.length ? [task.milestoneId === undefined ? null : phasePositions.get(task.milestoneId)!] : []),
    ...(task.howTested ? [task.howTested] : []),
    ...(task.about === undefined ? [] : [['about', task.about.source.pluginId, task.about.source.localId, task.about.kindId, task.about.collisionScope, task.about.entryId]]),
    ...(task.parts?.length ? [['parts', ...task.parts]] : []),
  ]);
  // Keep SAVE's digest for existing flat plans, including copies.
  const proposal = workflow
    ? digest('workflow-authored', [title ?? null, workflow.workspaceRefId ?? null, authored, tasks.map(task => task.agent ?? null)])
    : digest('authored', milestones?.length
      ? [milestones.map(({ title, details }) => [title, details ?? null]), authored] : authored);
  const rootId = workflow
    ? `plan-${digest('workflow-step', [workflow.runId, workflow.invocationRecordId])}`
    : joins === undefined
      ? planRootId(sessionId, source.kind, source.id, copy ? proposal : undefined)
      : `plan-${computeCanonicalDomainSeparatedDigest('happier.task.plan.joined-job.v1', [joins, 'job'])}`;
  const jobTaskId = workflow || joins !== undefined || tasks.length > 1 || milestones?.length || trackerCopy ? rootId : undefined;
  return { proposal, rootId, jobTaskId };
}

function buildParts(plan: TodoPlan, rootId: string, grouped: boolean, owner: string, now: number, saved?: SavedPlan, workIds?: ReadonlyMap<string, string>) {
  const phases = plan.milestones ?? [];
  const templates = [
    ...phases.map(part => ({ kind: 'phase' as const, part })),
    ...plan.tasks.map(part => ({ kind: 'task' as const, part })),
  ].map(template => ({ ...template, signature: signature(template.kind, template.part.title, template.part.details,
    template.kind === 'task' ? template.part.howTested : undefined,
    template.kind === 'task' ? template.part.about : undefined,
    template.kind === 'task' ? template.part.parts : undefined) }));
  const counts = (parts: readonly { signature: string }[]) => {
    const counts = new Map<string, number>();
    for (const { signature } of parts) counts.set(signature, (counts.get(signature) ?? 0) + 1);
    return counts;
  };
  const draftCounts = counts(templates);
  const savedCounts = counts(saved?.parts ?? []);
  const bySignature = new Map(saved?.parts.map(part => [part.signature, part]));
  const savedById = new Map(saved?.parts.map(part => [part.id, part]));
  let nextTask = saved?.nextTask ?? (plan.joins === undefined ? 0 : 1);
  let nextPhase = saved?.nextPhase ?? 0;
  const assigned = templates.map(template => {
    const workId = template.kind === 'task' && template.part.id !== undefined ? workIds?.get(template.part.id) : undefined;
    const match = workId === undefined ? undefined : savedById.get(workId);
    const previous = workId !== undefined ? (match?.retained ? undefined : match)
      : draftCounts.get(template.signature) === 1 && savedCounts.get(template.signature) === 1 ? bySignature.get(template.signature) : undefined;
    const id = previous?.id ?? workId ?? (template.kind === 'phase' ? partId(rootId, 'phase', nextPhase++)
      : grouped ? partId(rootId, 'task', nextTask++) : rootId);
    return { ...template, id, previous };
  });
  const phaseIds = new Map(phases.flatMap(({ id }, position) => id === undefined ? [] : [[id, assigned[position]!.id]]));
  const taskIds = new Map(workIds);
  for (const [position, part] of assigned.slice(phases.length).entries()) taskIds.set(plan.tasks[position]!.id, part.id);
  const parts: DraftPart[] = assigned.map(({ id, kind, signature, previous }, position) => {
    const draft = kind === 'task' ? plan.tasks[position - phases.length]! : undefined;
    const { title, details } = assigned[position]!.part;
    const notes = appendStepParts(details, draft?.parts);
    const parentId = draft?.milestoneId === undefined ? (grouped ? rootId : undefined) : phaseIds.get(draft.milestoneId);
    const baseFromTaskId = draft?.baseFromTaskId === undefined ? undefined : taskIds.get(draft.baseFromTaskId)!;
    const agent = draft?.agent;
    const todo: TodoItemV1 = {
      ...createTodoItemV1({ id, title, createdBy: owner, ...(plan.workflow ? { owner } : {}),
        ...(parentId === undefined ? {} : { parentId }), ...(kind === 'phase' ? { group: true } : {}),
        ...(notes === undefined ? {} : { notes }),
        ...(draft?.about === undefined ? {} : { about: draft.about }),
        ...(draft?.howTested ? { howTested: draft.howTested } : {}),
        ...(draft?.blockedBy === undefined ? {} : { blockedBy: draft.blockedBy.map(id => taskIds.get(id)!) }),
      }, now),
      ...(draft?.botId === undefined ? {} : { assignee: { kind: 'bot' as const, botId: draft.botId } }),
      ...(kind === 'task' && plan.workflow?.workspaceRefId !== undefined
        ? { startWorkspaceRefId: plan.workflow.workspaceRefId } : {}),
      ...(baseFromTaskId === undefined && agent === undefined ? {} : { planWorker: {
        ...(baseFromTaskId === undefined ? {} : { baseFromTaskId }), ...(agent === undefined ? {} : { agent }),
      } }),
    };
    if (draft?.endedAttempt) {
      rememberTodoWorker(todo, draft.endedAttempt);
      todo.workSaveEndedAttempt = true;
    }
    return { id, kind, signature, previous, todo: applyWorkObservation(todo, draft?.work, now) };
  });
  return { parts, nextTask, nextPhase, draftCounts };
}

function underWay(todo: TodoItemV1) {
  const state = resolveTodoStateV1(todo);
  return (state !== 'unstarted' && state !== 'backlog') || todo.attemptBinding !== undefined
    || hasTodoEarlierWorkV1(todo) || Object.keys(todo.linkedSessions ?? {}).length > 0;
}

type PlanRow = { todo: TodoItemV1; storedTodo: unknown; version: number; opened?: OpenedTaskResourceV1 };
type Rows = ReadonlyMap<string, PlanRow | null>;

const isPlanConflict = (error: unknown): error is TaskResourceClientErrorV1 => error instanceof TaskResourceClientErrorV1
  && (error.code === 'task_version_conflict' || error.code === 'task_not_found');

function openPlanKvRow(id: string, row: { value: unknown; version: number }): PlanRow | null | 'deleted' | undefined {
  if (row.value === null) return row.version >= 0 ? 'deleted' : undefined;
  const parsed = TodoItemV1StoredSchema.safeParse(row.value);
  return parsed.success && parsed.data.id === id ? { todo: parsed.data, storedTodo: row.value, version: row.version } : null;
}

function adoptPlanTask(current: TodoItemV1, proposed: TodoItemV1, now: number, step?: TodoPlan['tasks'][number]): TodoItemV1 {
  const notes = appendStepParts(current.notes, step?.parts);
  const bot = step?.botId !== undefined && proposed.assignee?.kind === 'bot' && canChooseTodoPlanAgentV1(current)
    ? proposed.assignee : undefined;
  return { ...current, parentId: proposed.parentId, updatedAt: now,
    ...(bot === undefined ? {} : { assignee: bot }),
    ...(notes === current.notes ? {} : { notes }),
    ...(proposed.blockedBy === undefined ? {} : { blockedBy: [...(current.blockedBy ?? []), ...proposed.blockedBy.filter(blocker => !current.blockedBy?.includes(blocker))] }),
    // An Agent chosen on the Task before stays; the plan's own base replaces the former one.
    ...(proposed.planWorker === undefined ? {} : { planWorker: { ...proposed.planWorker,
      ...(current.planWorker?.agent === undefined ? {} : { agent: current.planWorker.agent }) } }),
  };
}

function compareTodoPlan(plan: TodoPlan, draft: ReturnType<typeof buildParts>, saved: SavedPlan, rows: Rows, now: number) {
  const matched = new Set(draft.parts.map(part => part.id));
  const omitted = saved.parts.filter(part => !matched.has(part.id));
  const savedIds = new Set(saved.parts.map(({ id }) => id));
  const changed: TodoItemV1[] = [];
  const proposedConditions: TodoItemV1[] = [];
  const unchanged: string[] = [];
  const dependenciesChanged: string[] = [];
  const detailsChanged: string[] = [];
  const moved: string[] = [];
  const authored = new Map<string, Pick<SavedPart, 'dependencies' | 'parentId'>>();
  for (const [position, part] of draft.parts.entries()) {
    const row = rows.get(part.id);
    if (!part.previous) {
      if (!row) changed.push(part.todo);
      else {
        // Previously adopted Tasks keep their own description on later plan revisions.
        const newStep = savedIds.has(part.id) ? undefined : plan.tasks[position - (plan.milestones?.length ?? 0)];
        const next = adoptPlanTask(row.todo, { ...part.todo, parentId: row.todo.parentId ?? part.todo.parentId }, now, newStep);
        const changesBlockers = dependencySignature(next) !== dependencySignature(row.todo);
        const changesNotes = next.notes !== row.todo.notes;
        if (next.parentId !== row.todo.parentId) moved.push(part.id);
        if (changesBlockers) dependenciesChanged.push(part.id);
        if (changesNotes) detailsChanged.push(part.id);
        if (next.parentId !== row.todo.parentId || changesBlockers || changesNotes || next.assignee !== row.todo.assignee) changed.push(next);
      }
    } else if (row) {
      const current = row.todo;
      const desired = part.todo;
      const dependencies = dependencySignature(desired);
      const hasBegun = underWay(current);
      const ownsDependencies = !hasBegun && dependencySignature(current) === part.previous.dependencies;
      const ownsParent = current.parentId === part.previous.parentId;
      // An issue Task can be matched again after the person moves it out of the job.
      const changeDetails = !part.previous.retained && row.version === part.previous.version
        && part.signature !== part.previous.signature;
      const appendRetainedDependencies = part.previous.retained && dependencies !== part.previous.dependencies;
      const revisedConditions = appendRetainedDependencies || (changeDetails && !ownsDependencies)
        ? adoptPlanTask(current, desired, now) : desired;
      const changeDependencies = (ownsDependencies || changeDetails || appendRetainedDependencies)
        && dependencySignature(revisedConditions) !== dependencySignature(current);
      const changeParent = ownsParent && desired.parentId !== current.parentId;
      authored.set(part.id, {
        dependencies: ownsDependencies || appendRetainedDependencies ? dependencies : part.previous.dependencies,
        parentId: ownsParent ? desired.parentId : part.previous.parentId,
      });
      const baseFromTaskId = revisedConditions.planWorker?.baseFromTaskId;
      const agent = current.planWorker?.agent;
      const planWorker = baseFromTaskId === undefined && agent === undefined ? undefined : {
        ...(baseFromTaskId === undefined ? {} : { baseFromTaskId }), ...(agent === undefined ? {} : { agent }),
      };
      const next = { ...current, updatedAt: now,
        ...(changeDependencies ? { blockedBy: revisedConditions.blockedBy, planWorker } : {}),
        ...(changeParent ? { parentId: desired.parentId } : {}),
        ...(changeDetails ? { title: desired.title, notes: desired.notes, howTested: desired.howTested } : {}),
      };
      if (changeDependencies || changeParent || changeDetails) changed.push(next);
      // Preserve underway work, but let the graph writer see newly proposed conditions before accepting the revision.
      if (hasBegun && desired.blockedBy?.length
        && dependencySignature({ blockedBy: desired.blockedBy, planWorker: current.planWorker }) !== part.previous.dependencies) {
        proposedConditions.push({ ...next, blockedBy: [...(current.blockedBy ?? []), ...desired.blockedBy] });
      }
      if (changeDependencies) dependenciesChanged.push(part.id);
      if (changeParent) moved.push(part.id);
      if (changeDetails) detailsChanged.push(part.id);
      if (!changeDependencies && !changeParent && !changeDetails && !hasBegun) unchanged.push(part.id);
    } else {
      authored.set(part.id, { dependencies: part.previous.dependencies, parentId: part.previous.parentId });
    }
  }
  const removalCandidates = new Set(omitted.flatMap(part => {
    const row = rows.get(part.id);
    return row && !part.retained && row.version === part.version && !underWay(row.todo)
      && !draft.draftCounts.has(part.signature) ? [part.id] : [];
  }));
  const parents = new Map<string, string | undefined>();
  for (const [id, row] of rows) if (row) parents.set(id, row.todo.parentId);
  for (const todo of changed) parents.set(todo.id, todo.parentId);
  // Offer removals together. Apply validates the actual selection and any references outside the plan.
  for (const [id, parent] of parents) {
    if (removalCandidates.has(id)) continue;
    let parentId = parent;
    while (parentId !== undefined && removalCandidates.delete(parentId)) parentId = parents.get(parentId);
  }
  const removable = [...removalCandidates];
  for (const { id } of omitted) {
    const row = rows.get(id);
    if (row && !removalCandidates.has(id) && !underWay(row.todo)) unchanged.push(id);
  }
  const present = new Set(draft.parts.filter(part => !part.previous || rows.get(part.id)).map(part => part.id));
  const comparison = {
    added: plan.tasks.flatMap(({ id }, position) => {
      const part = draft.parts[(plan.milestones?.length ?? 0) + position]!;
      return !part.previous && !rows.has(part.id) ? [id] : [];
    }),
    addedPhases: (plan.milestones ?? []).flatMap((_phase, position) => draft.parts[position]!.previous ? [] : [position]),
    removable, unchanged, dependenciesChanged, moved, ...(detailsChanged.length ? { detailsChanged } : {}),
    underWay: saved.parts.flatMap(({ id }) => {
      const row = rows.get(id);
      return row && underWay(row.todo) ? [id] : [];
    }),
  };
  return { ...draft, omitted, changed, proposedConditions, present, comparison, authored };
}

function recordPart(part: Pick<DraftPart, 'id' | 'signature' | 'todo'>, version: number): SavedPart {
  return { id: part.id, signature: part.signature, version, dependencies: dependencySignature(part.todo),
    ...(part.todo.parentId === undefined ? {} : { parentId: part.todo.parentId }) };
}

export async function executeTodoPlanSaveV1({ plan, lookUpOnly, scope, port, resources, requireCurrent, pressingPerson, readOutsideCandidates, validate, mutate }: Readonly<{
  plan: TodoPlan; lookUpOnly: boolean; scope: InternalTaskScope; port: AccountJsonKvCollectionPort;
  pressingPerson?: string;
  readOutsideCandidates: () => Promise<readonly (PlanRow & { ownerAccountId: string })[]>;
  resources: Pick<TaskResourceClientV1, 'list' | 'savePlanBatch'> | null; requireCurrent: () => void;
  validate: (rows: readonly TodoItemV1[], context?: { joined: TodoItemV1 } | { removed: ReadonlySet<string>; missing: readonly string[] }) =>
    Promise<{ reason: string } | ReferenceRefusal | undefined>;
  mutate: AccountJsonKvCollectionPort['mutate'];
}>): Promise<TodoPlanSaveOutput> {
  const phaseCount = plan.milestones?.length ?? 0;
  const { joins } = plan;
  if ((plan.tasks.length + phaseCount === 0 && !plan.revision && !plan.compare) || (joins !== undefined && plan.copy)) {
    return { status: 'refused', reason: 'invalid_input' };
  }
  const now = Date.now();
  const refuse = (reason: string): TodoPlanSaveOutput => ({ status: 'refused', reason });
  const trackerCopyTasks = (
    taskIds: readonly string[], job: string | undefined, read: (id: string) => TodoItemV1 | null | undefined,
  ): Applied['trackerCopyTasks'] => {
    if (!plan.trackerCopy || job === undefined) return undefined;
    const jobTitle = plan.title ?? plan.tasks[0]?.title ?? plan.milestones?.[0]?.title;
    const candidates = [
      { taskId: job, title: plan.copy ? `${jobTitle} (2)` : jobTitle, notes: undefined },
      ...plan.tasks.map((part, position) => ({
        taskId: taskIds[position]!, title: part.title, notes: appendStepParts(part.details, part.parts),
      })),
    ];
    return candidates.flatMap(({ taskId, title, notes }) => {
      const todo = read(taskId);
      return todo?.creationIntent === 'tracker_copy' && todo.about === undefined
        && (todo.trackerCopyAttempt === undefined || todo.trackerCopyAttempt.refused)
        && todo.title === title && todo.notes === notes
        ? [{ taskId, title: todo.title, ...(notes === undefined ? {} : { notes }) }]
        : [];
    });
  };
  const applied = (ids: readonly string[], read: (id: string) => TodoItemV1 | null | undefined, job?: string,
    copyTasks?: Applied['trackerCopyTasks']): Applied => ({
    status: 'plan_applied', scope, ...(job === undefined ? {} : { jobTaskId: job }),
    ...(copyTasks === undefined ? {} : { trackerCopyTasks: copyTasks }),
    ...(phaseCount ? { phases: plan.milestones!.flatMap(({ id }, position) => read(ids[position]!)
      ? [{ milestoneId: id, taskId: ids[position]! }] : []) } : {}),
    tasks: plan.tasks.flatMap(({ id }, position) => {
      const taskId = ids[phaseCount + position]!;
      const todo = read(taskId);
      const agent = todo?.planWorker?.agent;
      return todo ? [{ planTaskId: id, taskId, ...(agent === undefined ? {} : { agent }),
        ...(todo.assignee?.kind === 'bot' ? { botId: todo.assignee.botId } : {}) }] : [];
    }),
  });
  const readRows = async (ids: readonly string[]): Promise<ReadonlyMap<string, PlanRow | null | 'deleted'>> => {
    if (resources) {
      try {
        const requests = [];
        for (let start = 0; start < ids.length; start += LOOK_UP_IDS_PER_REQUEST) {
          requests.push(resources.list({ ownerAccountId: scope.accountId, selection: { kind: 'ids', tasks: ids.slice(start, start + LOOK_UP_IDS_PER_REQUEST)
            .map(taskId => ({ ownerAccountId: scope.accountId, taskId })) } }));
        }
        return new Map((await Promise.all(requests)).flatMap(({ tasks, unavailableTasks }) => [
          ...tasks.map(opened => [opened.todo.id, { todo: opened.todo, storedTodo: opened.storedTodo, version: opened.resource.version, opened }] as const),
          ...unavailableTasks.map(({ taskId }) => [taskId, null] as const),
        ]));
      } catch (error) {
        if (!(error instanceof TaskResourceClientErrorV1)
          || (error.code !== 'task_resource_unsupported' && error.code !== 'task_selection_unsupported')) throw error;
      }
    }
    const keys = ids.map(taskKey);
    const rows = await port.readMany?.(keys) ?? new Map(await Promise.all(keys.map(async key => [key, await port.read(key)] as const)));
    const found = new Map<string, PlanRow | null | 'deleted'>();
    for (const id of ids) {
      const row = rows.get(taskKey(id));
      const opened = row && openPlanKvRow(id, row);
      if (opened !== undefined) found.set(id, opened);
    }
    return found;
  };

  type IndexRow = Awaited<ReturnType<AccountJsonKvCollectionPort['read']>>;
  type PlanWrite = { todo: TodoItemV1; current?: PlanRow };
  const writePlanRows = async (writes: readonly PlanWrite[], nextIndex: IndexRow, anchor?: PlanRow) => {
    const existing = anchor?.opened?.dataKey ? anchor.opened : writes.find(({ current }) => current?.opened?.dataKey)?.current?.opened;
    let results: readonly { key: string; version: number }[];
    // Account storage can't seal a Task under the key it is shared with.
    if (resources && existing) {
      try {
        ({ results } = await resources.savePlanBatch({
          root: existing, writes: writes.map(({ todo, current }) => ({ todo, current: current?.opened })), checks: [], removals: [], index: nextIndex,
        }));
      } catch (error) {
        if (!isPlanConflict(error)) throw error;
        return { conflicts: error.key === undefined ? [] : [error.key] };
      }
    } else {
      const written = await mutate([...writes.map(({ todo, current }) => ({ key: taskKey(todo.id), version: current?.version ?? -1,
        value: current ? retainStoredFields(current.storedTodo, current.todo, todo) : todo })), { key: INDEX_KEY, ...nextIndex }]);
      if (!written.success) return { conflicts: written.errors.map(({ key }) => key) };
      results = written.results;
    }
    const keys = new Set(results.map(({ key }) => key));
    return { complete: [...writes.map(({ todo }) => taskKey(todo.id)), INDEX_KEY].every(key => keys.has(key)),
      todos: new Map(writes.map(({ todo }) => [todo.id, todo])) };
  };
  const saveInitial = async ({ draft, address, initial, indexRow, privatePlans, joined, joinedObservation, existingJob, adopted, refreshed }: {
    draft: TodoPlan; address: ReturnType<typeof addressTodoPlan>; initial: ReturnType<typeof buildParts>; indexRow: IndexRow;
    privatePlans?: Record<string, unknown>; joined?: PlanRow | null; joinedObservation?: TodoItemV1; existingJob?: PlanRow; adopted?: ReadonlyMap<string, PlanRow>;
    refreshed?: ReadonlyMap<string, PlanWrite>;
  }): Promise<Awaited<ReturnType<typeof writePlanRows>> | { refusal: NonNullable<Awaited<ReturnType<typeof validate>>> }> => {
    const { rootId, jobTaskId, proposal } = address;
    const initialIds = [...new Set([rootId, ...initial.parts.map(({ id }) => id)])];
    const index = indexRow.value === null ? { undoneOrder: [], completedOrder: [] } : TodoIndexV1StoredSchema.parse(indexRow.value);
    const partsToSave = initial.parts.map((part, position) => {
      const previous = adopted?.get(part.id)?.todo;
      if (!previous) return part;
      const step = draft.tasks[position - (draft.milestones?.length ?? 0)];
      return { ...part, todo: adoptPlanTask(previous, part.todo, now, step) };
    });
    const rows = partsToSave.map(part => part.todo);
    if (jobTaskId !== undefined) rows.unshift(existingJob?.todo ?? createTodoItemV1({ id: rootId, title: draft.title ?? draft.tasks[0]?.title
      ?? draft.milestones![0]!.title, group: true, createdBy: scope.accountId,
      owner: draft.workflow ? scope.accountId : draft.owner ?? pressingPerson }, now));
    const root = rows[0]!;
    if (!existingJob) {
      const prior = (joined ?? (draft.joins === undefined ? undefined : adopted?.get(draft.joins)))?.todo.planOrigin;
      const planOrigin: TodoItemV1['planOrigin'] = draft.workflow !== undefined
        ? { workflow: draft.workflow, digest: proposal }
        : prior && 'sessionId' in prior && prior.source.kind === 'session_work'
          ? { ...prior, source: { ...prior.source, id: rootId }, digest: proposal }
          : prior ? { ...prior, digest: proposal }
            : { sessionId: draft.sessionId, source: draft.source.kind === 'session_work'
                ? { ...draft.source, id: rootId } : draft.source, digest: proposal };
      rows[0] = { ...root, title: draft.copy ? `${root.title} (2)` : root.title, planOrigin };
    }
    const joinedPart = joined && { ...(joinedObservation ?? joined.todo), parentId: rootId };
    const refusal = await validate(joinedPart ? [...rows, joinedPart] : rows, adopted?.size
      ? { removed: new Set(), missing: [] } : joined ? { joined: joined.todo } : undefined);
    if (refusal) return { refusal };
    const writes: PlanWrite[] = rows.map(todo => {
      const current = todo.id === rootId ? existingJob : adopted?.get(todo.id);
      return { todo: draft.trackerCopy && !current ? { ...todo, creationIntent: 'tracker_copy' } : todo, current };
    });
    writes.push(...(refreshed?.values() ?? []));
    let undoneOrder = [...index.undoneOrder, ...initialIds.filter(id => id !== existingJob?.todo.id && !index.undoneOrder.includes(id))];
    const parts = privatePlans === undefined ? [] : initial.parts.map(part => {
      const previous = adopted?.get(part.id);
      return { ...recordPart(part, (previous?.version ?? -1) + 1), ...(previous ? { retained: true as const } : {}) };
    });
    if (joined && joinedPart) {
      const id = joinedPart.id;
      writes.push({ todo: joinedPart, current: joined });
      undoneOrder = [...index.undoneOrder.filter(taskId => taskId !== id), rootId,
        ...(joinedPart.done ? [] : [id]), ...initial.parts.filter(part => !index.undoneOrder.includes(part.id)).map(part => part.id)];
      // This part came from the person, outside authored matching and removal.
      parts.push({ ...recordPart({ id, signature: signature('joined', id), todo: joinedPart }, joined.version + 1), retained: true });
    }
    // A previous helper can leave Work before the next save. Keep its saved address in the private index.
    const workRoot = draft.workflow === undefined && draft.source.kind === 'session_work' && !draft.copy && draft.joins === undefined
      ? { savedWorkRoots: { ...readRecord(readRecord(indexRow.value).savedWorkRoots), [workSessionKey(draft.sessionId)]: rootId } } : {};
    const indexValue = retainStoredFields(indexRow.value, index, { ...index, undoneOrder, ...workRoot });
    const previous = existingJob ? readSavedPlan(indexRow.value, rootId) : undefined;
    const saved: SavedPlan = { digest: existingJob?.todo.planOrigin?.digest ?? proposal,
      nextTask: initial.nextTask, nextPhase: initial.nextPhase, parts: [...(previous?.parts ?? []), ...parts] };
    const nextIndex = { version: indexRow.version, value: privatePlans === undefined || jobTaskId === undefined ? indexValue
      : { ...indexValue, savedPlans: { ...privatePlans, [rootId]: saved } } };
    return writePlanRows(writes, nextIndex, existingJob?.opened?.dataKey ? existingJob : joined ?? undefined);
  };

  const workSource = plan.source?.kind === 'session_work';
  if (workSource && (plan.compare || plan.revision)) return refuse('invalid_input');

  // A Work offer identifies each helper independently. Copies and explicit joins keep their addressing.
  if (workSource && !plan.copy && joins === undefined && plan.tasks.length > 0) {
    const workIds = new Map(plan.tasks.map(({ id }) => [id, savedWorkTaskIdV1(plan.sessionId!, id)]));
    const partIds = [...workIds.values()];
    const known = new Map<string, PlanRow | 'deleted'>();
    const pending = new Map(plan.tasks.map(task => [taskKey(workIds.get(task.id)!), task]));
    const workReply = (phases?: Applied['phases'], jobTaskId?: string, copyTasks?: Applied['trackerCopyTasks'], refreshed?: ReadonlyMap<string, PlanWrite>): Applied => {
      const tasks = plan.tasks.flatMap(({ id, representedBy }) => {
        const taskId = workIds.get(id)!;
        const row = known.get(id);
        return row === 'deleted' || (row === undefined && representedBy !== undefined) ? [] : [{ planTaskId: id, taskId }];
      });
      const alreadySaved = plan.tasks.filter(({ id }) => known.has(id) && !refreshed?.has(workIds.get(id)!)).map(({ id }) => id);
      return {
        status: 'plan_applied', scope, tasks,
        ...(jobTaskId === undefined ? {} : { jobTaskId }), ...(phases === undefined ? {} : { phases }),
        ...(!lookUpOnly && alreadySaved.length ? { alreadySaved } : {}),
        ...(copyTasks === undefined ? {} : { trackerCopyTasks: copyTasks }),
      };
    };
    const remember = (task: TodoPlan['tasks'][number], row: PlanRow | 'deleted') => {
      known.set(task.id, row);
      pending.delete(taskKey(workIds.get(task.id)!));
    };
    const isSavedWork = (todo: TodoItemV1) => {
      const origin = todo.planOrigin;
      return todo.createdBy === scope.accountId && origin !== undefined && 'sessionId' in origin
        && origin.sessionId === plan.sessionId && origin.source.kind === 'session_work' && origin.source.id === todo.id;
    };

    const sessionKey = workSessionKey(plan.sessionId!);
    let indexRow = await port.read(INDEX_KEY);
    let conflictsWithoutProgress = 0;
    for (;;) {
      const mappedRoot = readRecord(readRecord(indexRow.value).savedWorkRoots)[sessionKey];
      const rootId = typeof mappedRoot === 'string' ? mappedRoot : undefined;
      const seen = await readRows([...new Set([...workIds.values(), ...(rootId === undefined ? [] : [rootId])])]);
      requireCurrent();
      for (const task of plan.tasks) {
        const row = seen.get(workIds.get(task.id)!);
        if (row === null) return refuse('task_content_unavailable');
        if (row !== undefined) remember(task, row);
        else if (known.get(task.id) !== 'deleted') {
          known.delete(task.id);
          const key = taskKey(workIds.get(task.id)!);
          if (task.representedBy === undefined) pending.set(key, task);
          else pending.delete(key);
        }
      }

      const liveRows = [...known.values()].filter(row => row !== 'deleted');
      const liveById = new Map(liveRows.map(row => [row.todo.id, row]));
      const parentIds = new Set(liveRows.flatMap(({ todo }) => todo.parentId === undefined ? [] : [todo.parentId]));
      const possibleRoot = rootId ?? parentIds.values().next().value;
      let root = possibleRoot === undefined ? undefined : seen.get(possibleRoot);
      if (possibleRoot !== undefined && !seen.has(possibleRoot) && rootId === undefined) {
        root = (await readRows([possibleRoot])).get(possibleRoot);
        requireCurrent();
      }
      if (root === null) return refuse('task_content_unavailable');
      if (root === 'deleted' || (rootId !== undefined && root === undefined)) return refuse('task_plan_deleted');
      if (root !== undefined && !isSavedWork(root.todo)) return refuse('task_join_already_parented');
      if (root === undefined && parentIds.size > 0) return refuse('task_plan_deleted');
      const job = root?.todo.group ? root : undefined;
      const standalone = job ? undefined : root ?? liveRows.find(row => !row.todo.parentId && isSavedWork(row.todo));
      if ((root !== undefined && root.todo.parentId !== undefined)
        || liveRows.some(({ todo }) => todo.parentId === undefined ? todo.id !== standalone?.todo.id : todo.parentId !== job?.todo.id)) {
        return refuse('task_join_already_parented');
      }
      if (liveRows.some(({ todo }) => todo.parentId === undefined && !isSavedWork(todo))) return refuse('task_plan_deleted');

      const privatePlans = readRecord(readRecord(indexRow.value).savedPlans);
      const refreshed = new Map<string, PlanWrite>();
      if (!lookUpOnly) {
        for (const task of plan.tasks) {
          const runId = readSavedWorkflowRunId(task.id);
          const current = known.get(task.id);
          if (!runId || !task.work || current === undefined || current === 'deleted') continue;
          const { todo } = current;
          // A question or a second round of work can reuse the same claim binding.
          if (todo.ask !== undefined || hasTodoEarlierWorkV1(todo) || resolveTodoStateV1(todo) !== 'started'
            || !(sameTodoAttempt(todo.attemptBinding, { sessionId: plan.sessionId!, runId })
              || sameTodoAttempt(todo.attemptBinding, task.work.attempt))) continue;
          const observed = applyWorkObservation(todo, task.work, now);
          if (observed !== todo) refreshed.set(todo.id, { todo: observed, current });
        }
      }

      if (pending.size === 0) {
        if (liveRows.length === 0 && known.size > 0) return refuse(lookUpOnly ? 'task_plan_not_saved' : 'task_plan_deleted');
        const jobTaskId = liveRows.length > 0 ? job?.todo.id : undefined;
        if (refreshed.size) {
          const written = await writePlanRows([...refreshed.values()], indexRow);
          if (written.conflicts) {
            if (++conflictsWithoutProgress === 2) return refuse('task_conflict');
            indexRow = await port.read(INDEX_KEY);
            continue;
          }
          if (!written.complete) return { status: 'uncertain', reason: 'task_receipt_incomplete' };
        }
        return workReply(undefined, jobTaskId, trackerCopyTasks(partIds, jobTaskId, id => (id === jobTaskId ? job : liveById.get(id))?.todo), refreshed);
      }
      if (lookUpOnly) return refuse('task_plan_not_saved');

      const tasks = plan.tasks.filter(task => pending.has(taskKey(workIds.get(task.id)!)));
      const draft = { ...plan, tasks };
      const firstId = workIds.get(tasks[0]!.id)!;
      const joined = job === undefined ? standalone : undefined;
      // Promotion also writes the standalone row. Apply both changes in that one write.
      const promoted = joined && refreshed.get(joined.todo.id);
      if (promoted) refreshed.delete(promoted.todo.id);
      const authored = addressTodoPlan(draft);
      const jobTaskId = job?.todo.id ?? (joined || tasks.length > 1 || phaseCount > 0 || plan.trackerCopy
        ? partId(joined?.todo.id ?? firstId, 'job', 0) : undefined);
      const address = { ...authored, rootId: jobTaskId ?? firstId, jobTaskId };
      const initial = buildParts(draft, address.rootId, jobTaskId !== undefined, scope.accountId, now, undefined, workIds);
      const written = await saveInitial({ draft, address, initial, indexRow, joined, joinedObservation: promoted?.todo, existingJob: job,
        privatePlans, refreshed });
      if (promoted) refreshed.set(promoted.todo.id, promoted);
      if ('refusal' in written) return { status: 'refused', ...written.refusal };
      if (!written.conflicts) {
        return written.complete
          ? workReply(plan.milestones?.map(({ id }, position) => ({ milestoneId: id, taskId: initial.parts[position]!.id })), jobTaskId,
            trackerCopyTasks(partIds, jobTaskId, id => written.todos.get(id) ?? (id === jobTaskId ? job : liveById.get(id))?.todo), refreshed)
          : { status: 'uncertain', reason: 'task_receipt_incomplete' };
      }

      const previousSize = pending.size;
      for (const key of written.conflicts) {
        const task = pending.get(key);
        // The next read replaces this when the Task is there. A key that conflicts and reads absent has a tombstone.
        if (task) remember(task, 'deleted');
      }
      // Preflight can report every mismatched row, while an atomic rollback can name just one.
      if (pending.size < previousSize) conflictsWithoutProgress = 0;
      else if (++conflictsWithoutProgress === 2) return refuse('task_conflict');
      indexRow = await port.read(INDEX_KEY);
    }
  }

  const address = addressTodoPlan(plan);
  const { rootId, jobTaskId, proposal } = address;
  const initial = buildParts(plan, rootId, jobTaskId !== undefined, scope.accountId, now);
  const initialIds = [...new Set([rootId, ...initial.parts.map(({ id }) => id)])];
  const replay = plan.revision && digest('revision', [plan.revision.review, [...new Set(plan.revision.remove)].sort()]);

  const inspect = async () => {
    const indexRow = await port.read(INDEX_KEY);
    const privatePlans = readRecord(readRecord(indexRow.value).savedPlans);
    const saved = readSavedPlan(indexRow.value, rootId);
    const ids = saved ? [rootId, ...saved.parts.map(({ id }) => id)] : [...initialIds, ...(joins === undefined ? [] : [joins])];
    const found = await readRows(ids);
    requireCurrent();
    const rows = new Map<string, PlanRow | null>();
    for (const [id, row] of found) if (row !== 'deleted') rows.set(id, row);
    return { indexRow, privatePlans, saved, rows, root: found.get(rootId), joined: joins === undefined ? undefined : rows.get(joins) };
  };

  const matchOutsideParts = async (draft: ReturnType<typeof buildParts>, targetJobId?: string, joined?: PlanRow | null, saved?: SavedPlan) => {
    const proposed = plan.tasks.filter((task, position) => task.about !== undefined && !draft.parts[phaseCount + position]?.previous);
    const candidates = proposed.length === 0 ? [] : await readOutsideCandidates();
    const loose = joined == null ? candidates : candidates.filter(row => row.todo.id !== joined.todo.id);
    const looseIssues: NonNullable<TodoItemV1['about']>[] = [];
    const adopted = new Map<string, PlanRow>();
    const adoptedIds = new Map<string, string>();
    const reserved = new Set(draft.parts.flatMap(part => part.previous ? [part.id] : []));
    const savedPartsById = new Map(saved?.parts.map(part => [part.id, part]));
    for (const task of proposed) {
      const about = task.about!;
      const inJob = targetJobId === undefined ? [] : findTodoJobIssueMatchesV1(candidates, scope.accountId, targetJobId, about);
      if (!inJob) return { refusal: { status: 'refused' as const, reason: 'task_parent_unreadable' } };
      const explicitlyJoined = joined && !reserved.has(joined.todo.id) && !joined.todo.done
        && joined.todo.about && sameTriageEntryReference(joined.todo.about, about)
        ? { ...joined, ownerAccountId: scope.accountId } : undefined;
      const inJobAvailable = inJob.filter(row => {
        if (reserved.has(row.todo.id)) return false;
        const part = savedPartsById.get(row.todo.id);
        return part === undefined || (!underWay(row.todo) && row.version === part.version);
      });
      const savedMatch = saved?.parts.find(part => !part.retained && inJobAvailable.some(row => row.todo.id === part.id));
      const priorRow = savedMatch && inJobAvailable.find(row => row.todo.id === savedMatch.id);
      const mayTakeLoose = !explicitlyJoined && inJob.length === 0
        && !looseIssues.some(issue => sameTriageEntryReference(issue, about));
      const selection = mayTakeLoose
        ? selectTodoOutsideTakeV1(loose.filter(row => !reserved.has(row.todo.id)), scope.accountId, about, undefined, { looseOnly: true })
        : undefined;
      const matches = explicitlyJoined ? [explicitlyJoined] : priorRow ? [priorRow] : selection === undefined ? inJobAvailable
        : selection.kind === 'choices' ? selection.candidates : selection.kind === 'selected' ? [selection.candidate] : [];
      const useTask = Object.hasOwn(plan.useTasks ?? {}, task.id) ? plan.useTasks?.[task.id] : undefined;
      if (selection?.kind === 'choices' && pressingPerson === undefined) {
        looseIssues.push(about);
        continue;
      }
      if (matches.length > 1 && useTask === undefined && pressingPerson !== undefined) return { refusal: {
        status: 'task_choices' as const, planTaskId: task.id,
        choices: matches.map(({ todo, ownerAccountId }) => ({ task: { ownerAccountId, taskId: todo.id }, title: todo.title })),
      } };
      const row = useTask === undefined ? matches[0] : matches.find(({ todo, ownerAccountId }) =>
        useTask.taskId === todo.id && useTask.ownerAccountId === ownerAccountId);
      if (useTask !== undefined && !row) return { refusal: { status: 'refused' as const, reason: 'task_conflict' } };
      if (!row) continue;
      if (explicitlyJoined || selection !== undefined) looseIssues.push(about);
      reserved.add(row.todo.id);
      adopted.set(row.todo.id, row);
      adoptedIds.set(task.id, row.todo.id);
    }
    return { adopted, adoptedIds };
  };

  const existing = async (state: Awaited<ReturnType<typeof inspect>>, canWrite: boolean): Promise<TodoPlanSaveOutput | null> => {
    const { indexRow, privatePlans, saved, rows: savedRows, root, joined } = state;
    const rows = new Map(savedRows);
    if (root === undefined || root === 'deleted') {
      if (root === 'deleted' || initialIds.some(id => rows.has(id)) || (saved && (!lookUpOnly || rows.size > 0))
        || joined?.todo.parentId === rootId) return refuse('task_plan_deleted');
      // A revision can locate an existing joined job and never admits a new join.
      if (plan.revision || plan.compare) return refuse('task_plan_not_saved');
      if (joins !== undefined) {
        if (joined === undefined) return refuse('task_join_deleted');
        if (joined === null) return refuse('task_content_unavailable');
        if (joined.todo.parentId !== undefined) return refuse('task_join_already_parented');
        if (joined.todo.group) return refuse('task_join_group');
      }
      return lookUpOnly ? refuse('task_plan_not_saved') : null;
    }
    if (root === null) return refuse('task_content_unavailable');
    const changed: Changed = { status: 'refused', reason: 'task_plan_changed', jobTaskId: rootId };
    if (root.todo.planOrigin?.digest === proposal && (!replay || saved?.replay === replay)) {
      if (!saved && !root.todo.group && plan.trackerCopy) return applied([rootId], () => root.todo);
      const ids = (saved?.parts ?? initial.parts).map(({ id }) => id);
      const job = saved ? rootId : jobTaskId;
      return applied(ids, id => rows.get(id)?.todo, job, trackerCopyTasks(ids.slice(phaseCount), job, id => rows.get(id)?.todo));
    }
    if (workSource) return refuse('task_conflict');
    if (!plan.compare && !plan.revision) return changed;
    if (!saved || saved.digest !== root.todo.planOrigin?.digest) return refuse('task_plan_version_unavailable');
    if ([...rows.values()].some(row => !row)) return refuse('task_content_unavailable');

    let draft = buildParts(plan, rootId, true, scope.accountId, now, saved);
    const match = await matchOutsideParts(draft, rootId, undefined, saved);
    if (match.refusal) return match.refusal;
    for (const [id, row] of match.adopted) rows.set(id, row);
    if (match.adoptedIds.size) draft = buildParts(plan, rootId, true, scope.accountId, now, saved, match.adoptedIds);
    const compared = compareTodoPlan(plan, draft, saved, rows, now);
    const review = digest('review', [proposal, indexRow.version, [...rows].map(([id, row]) => [id, row!.version] as const)
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)]);
    changed.comparison = { review, ...compared.comparison };
    if (!canWrite || !plan.revision || plan.revision.review !== review) return changed;
    const remove = new Set(plan.revision.remove);
    if ([...remove].some(id => !compared.comparison.removable.includes(id))) return changed;
    if (!resources || !root.opened || [...rows.values()].some(row => !row?.opened)) return refuse('task_plan_version_unavailable');

    const writes = [...compared.changed.map(todo => plan.trackerCopy && !rows.has(todo.id)
      ? { ...todo, creationIntent: 'tracker_copy' as const } : todo),
      { ...root.todo, planOrigin: { ...root.todo.planOrigin!, digest: proposal } }];
    const missing = saved.parts.flatMap(({ id }) => rows.has(id) ? [] : [id]);
    const refusal = await validate([...writes, ...compared.proposedConditions], { removed: remove, missing });
    if (refusal) return { status: 'refused', ...refusal };
    const writtenIds = new Set(writes.map(todo => todo.id));
    const parts = compared.parts.map(part => {
      const version = rows.get(part.id)?.version;
      const baseline = part.previous && version !== part.previous.version ? part.previous.version : version ?? -1;
      return replaceStoredObject(savedPart.shape, part.previous, {
        ...recordPart(part, baseline + (writtenIds.has(part.id) ? 1 : 0)), ...compared.authored.get(part.id),
        ...(part.previous?.retained || (!part.previous && match.adopted.has(part.id)) ? { retained: true } : {}),
      });
    });
    const retained = compared.omitted.filter(part => !remove.has(part.id)).map(part => ({ ...part, retained: true as const }));
    const next = replaceStoredObject(savedPlan.shape, saved, {
      digest: proposal, nextTask: compared.nextTask, nextPhase: compared.nextPhase, parts: [...parts, ...retained], replay,
    });
    const index = TodoIndexV1StoredSchema.parse(indexRow.value);
    const indexValue = retainStoredFields(indexRow.value, index, {
      undoneOrder: [...index.undoneOrder.filter(id => !remove.has(id)),
        ...compared.changed.filter(todo => !index.undoneOrder.includes(todo.id) && (!rows.has(todo.id) || match.adopted.has(todo.id))).map(todo => todo.id)],
      completedOrder: index.completedOrder.filter(id => !remove.has(id)),
    });
    const versions = [...rows].map(([taskId, row]) => ({ taskId, expectedVersion: row!.version }));
    try {
      const result = await resources.savePlanBatch({
        root: root.opened,
        writes: writes.map(todo => ({ todo, current: rows.get(todo.id)?.opened })),
        checks: versions.filter(({ taskId }) => !writtenIds.has(taskId) && !remove.has(taskId)),
        removals: versions.filter(({ taskId }) => remove.has(taskId)).map(row => ({ ...row, changes: [], preserveDiscussion: true })),
        index: { value: { ...indexValue, savedPlans: { ...privatePlans, [rootId]: next } }, version: indexRow.version },
      });
      const keys = new Set(result.results.map(({ key }) => key));
      const written = new Map(writes.map(todo => [todo.id, todo]));
      const ids = compared.parts.map(({ id }) => id);
      return [...writes.map(todo => taskKey(todo.id)), ...[...remove].map(taskKey), INDEX_KEY].every(key => keys.has(key))
        ? applied(ids, id => compared.present.has(id) ? written.get(id) ?? rows.get(id)?.todo : undefined, rootId,
          trackerCopyTasks(ids.slice(phaseCount), rootId, id => written.get(id)))
        : { status: 'uncertain', reason: 'task_receipt_incomplete' };
    } catch (error) {
      if (!(error instanceof TaskResourceClientErrorV1)) throw error;
      if (error.code === 'task_has_discussion' && error.key?.startsWith(ACCOUNT_JSON_KV_PREFIXES.todo)) {
        return { status: 'refused', reason: error.code, taskId: error.key.slice(ACCOUNT_JSON_KV_PREFIXES.todo.length) };
      }
      if (isPlanConflict(error)) return await existing(await inspect(), false) ?? changed;
      throw error;
    }
  };

  // Keep SAVE's existing first-save order conflict handling. A reviewed version never retries a write.
  for (let attempt = 0; attempt < 2; attempt++) {
    const state = await inspect();
    const before = await existing(state, !lookUpOnly);
    if (before) return before;
    const { indexRow, privatePlans } = state;
    const match: Awaited<ReturnType<typeof matchOutsideParts>> = jobTaskId === undefined || workSource || plan.workflow !== undefined ? { adopted: new Map<string, PlanRow>(), adoptedIds: new Map<string, string>() }
      : await matchOutsideParts(initial, undefined, state.joined);
    if (match.refusal) return match.refusal;
    const { adopted, adoptedIds } = match;
    const joined = state.joined && !adopted.has(state.joined.todo.id) ? state.joined : undefined;
    const parts = adopted.size === 0 ? initial : buildParts(plan, rootId, true, scope.accountId, now, undefined, adoptedIds);
    const written = await saveInitial({ draft: plan, address, initial: parts, indexRow, privatePlans, joined, adopted });
    if ('refusal' in written) return { status: 'refused', ...written.refusal };
    if (!written.conflicts) {
      const ids = parts.parts.map(({ id }) => id);
      return written.complete ? applied(ids, id => written.todos.get(id), jobTaskId, trackerCopyTasks(ids.slice(phaseCount), jobTaskId, id => written.todos.get(id)))
        : { status: 'uncertain', reason: 'task_receipt_incomplete' };
    }
    const conflictingTasks = written.conflicts.filter(key => key !== INDEX_KEY);
    if (conflictingTasks.length > 0) {
      const latest = await existing(await inspect(), false);
      if (latest) return latest;
      // A new key conflicted and now reads absent: Home has its tombstone.
      const editedOriginal = joins !== undefined && conflictingTasks.every(key => key === taskKey(joins));
      return refuse(editedOriginal || conflictingTasks.some(key => [...adopted.keys()].some(id => taskKey(id) === key))
        ? 'task_conflict' : 'task_plan_deleted');
    }
  }
  return refuse('task_conflict');
}
