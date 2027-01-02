import type { readInitiatingActionCallerV1 } from '../actions/invocationAuthority.js';
import { PlanStepAgentV1Schema } from '../messages/structured/planOutputV1.js';
import { WorkflowRunIdV1Schema } from '../workflows/workflowIdsV1.js';
import { WorkflowWorkspaceDescriptorV1Schema } from '../workflows/workflowWorkspaceV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { retainStoredFields } from '../json/retainStoredFields.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { sameTriageEntryReference, TaskLifecycleFactV1Schema, TriageEntryRefV1Schema, type TriageEntryRefV1 } from '../tasks/entryRefV1.js';
import { asProtocolZod, projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion, type ProtocolComposableSchema } from '../plugins/actions/protocolComposableSchema.js';
import { buildTaskAddressKeyV1, TaskResourceAddressV1Schema, TaskResourceErrorV1Schema, TaskResourceVersionV1Schema, type TaskResourceV1 } from './taskResourceV1.js';
import { ScmCommitOidSchema } from '../scm/commitPublication.js';
import { WorkerKeptArtifactAddressV1ProtocolSchema } from '../sessions/relations/workerUpdateV1.js';
import { DiscussionAddressV1Schema } from '../discussions/references.js';
import { WorkSpendingLimitV1Schema } from '../usage/workSpendingLimitV1.js';
import { digestTodoWorkerSessionIdV1 } from './todoWorkerSessionDigestV1.js';
import { SessionAcceptanceActorV1ProtocolSchema, WorkflowRunAcceptanceActorV1ProtocolSchema, type NonPersonAcceptanceActorV1 } from './acceptanceActorV1.js';
import { ReviewHandoverTaskReferenceV1Schema, type ReviewHandoverTaskReferenceV1 } from '../reviews/reviewHumanV1.js';

import {
  InternalTaskStartBaseV1Schema, TodoClaimAttemptBindingV1ProtocolSchema, type TodoClaimAttemptBindingV1,
} from './todoStartV1.js';

export { TodoClaimAttemptBindingV1ProtocolSchema, type TodoClaimAttemptBindingV1 } from './todoStartV1.js';
export * from './todoLabelColoursV1.js';
export { digestTodoWorkerSessionIdV1 };
export { NonPersonAcceptanceActorV1ProtocolSchema, type NonPersonAcceptanceActorV1 } from './acceptanceActorV1.js';
export { WorkerKeptArtifactAddressV1ProtocolSchema } from '../sessions/relations/workerUpdateV1.js';
const scopeIdentity = z.strictObject({ serverId: z.string().check(z.minLength(1)), accountId: z.string().check(z.minLength(1)) });
const sessionIdentity = (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(scopeIdentity, { sessionId: z.string().check(z.minLength(1)) }));
const linkedSession = z.strictObject({ title: z.string(), linkedAt: z.number(), session: z.optional(sessionIdentity) });
export const TodoWorkflowPlanOriginV1Schema = lazyZodSchema(() => z.strictObject({
  runId: z.string().check(z.minLength(1)),
  invocationRecordId: z.string().check(z.minLength(1)),
  workspaceRefId: WorkflowWorkspaceDescriptorV1Schema.shape.workspaceRefId,
}));
export type TodoWorkflowPlanOriginV1 = z.infer<typeof TodoWorkflowPlanOriginV1Schema>;

export const TodoStateV1Schema = lazyZodSchema(() => z.enum(['backlog', 'unstarted', 'started', 'ready_for_review', 'completed', 'canceled']));
export type TodoStateV1 = z.infer<typeof TodoStateV1Schema>;
const taskIdentity = defineProtocolString({ minLength: 1 });
const askAccount = z.string().check(z.minLength(1));
export const TodoAskChangeV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ask: askAccount, accessBefore: z.optional(z.enum(['none', 'view'])),
    reviewHandover: z.optional(ReviewHandoverTaskReferenceV1Schema) }), z.enum(['take', 'not_now', 'take_back']),
]));
export type TodoAskChangeV1 = z.infer<typeof TodoAskChangeV1Schema>;
export const TodoOutsideTaskAddressV1ProtocolSchema = projectZodProtocolSchema(TaskResourceAddressV1Schema);
export const TodoOutsideTakeClaimV1ProtocolSchema = defineProtocolObject({
  kind: defineProtocolLiteral('take'), attemptBinding: TodoClaimAttemptBindingV1ProtocolSchema,
  takeKey: taskIdentity, replay: TodoOutsideTaskAddressV1ProtocolSchema.optional(),
}, { policy: 'closed' });
const outsideTaskChoice = defineProtocolObject({
  task: TodoOutsideTaskAddressV1ProtocolSchema, title: defineProtocolString(),
}, { policy: 'closed' });
export const TodoOutsideTakeSelectionV1ProtocolSchema = defineProtocolUnion([
  defineProtocolObject({
    status: defineProtocolLiteral('task_claimed'), task: TodoOutsideTaskAddressV1ProtocolSchema,
    holder: TodoClaimAttemptBindingV1ProtocolSchema,
  }, { policy: 'closed' }),
  defineProtocolObject({
    status: defineProtocolLiteral('task_choices'), planTaskId: taskIdentity.optional(), choices: defineProtocolArray(outsideTaskChoice),
  }, { policy: 'closed' }),
]);
const outsideTakeRefusalFields = {
  status: defineProtocolLiteral('refused'), reason: defineProtocolString(), task: TodoOutsideTaskAddressV1ProtocolSchema.optional(),
};
export const TodoOutsideTakeRefusalV1ProtocolSchema = defineProtocolObject(outsideTakeRefusalFields, { policy: 'closed' });
export const TodoOutsideTakeFailureV1ProtocolSchema = defineProtocolUnion([
  TodoOutsideTakeSelectionV1ProtocolSchema,
  defineProtocolObject({ ...outsideTakeRefusalFields, message: defineProtocolString().optional() }, { policy: 'closed' }),
  defineProtocolObject({
    status: defineProtocolUnion([defineProtocolLiteral('failed'), defineProtocolLiteral('uncertain')]),
    reason: defineProtocolString(),
  }, { policy: 'closed' }),
  defineProtocolObject({ status: defineProtocolLiteral('unavailable') }, { policy: 'closed' }),
]);
export type TodoOutsideTakeFailureV1 = ReturnType<typeof TodoOutsideTakeFailureV1ProtocolSchema.parse>;
const taskCommit = projectZodProtocolSchema(ScmCommitOidSchema);
const taskPullRequest = defineProtocolObject({ url: taskIdentity, headSha: taskCommit.optional() }, { policy: 'closed' });
const taskVersion: ProtocolComposableSchema<number> = projectZodProtocolSchema(TaskResourceVersionV1Schema);
const taskResults = defineProtocolArray(WorkerKeptArtifactAddressV1ProtocolSchema);
const deploymentOutcome = defineProtocolUnion([defineProtocolLiteral('clean'), defineProtocolLiteral('regression')]);
const taskPersonActor = defineProtocolObject({ kind: defineProtocolLiteral('person'), accountId: taskIdentity }, { policy: 'closed' });
const taskCompletionActor = defineProtocolUnion([taskPersonActor, SessionAcceptanceActorV1ProtocolSchema]);
export type TodoCompletionActorV1 = ReturnType<typeof taskCompletionActor.parse>;
export const TodoAcceptanceActorV1ProtocolSchema = defineProtocolUnion([
  taskPersonActor,
  SessionAcceptanceActorV1ProtocolSchema,
  WorkflowRunAcceptanceActorV1ProtocolSchema,
]);
export type TodoAcceptanceActorV1 = ReturnType<typeof TodoAcceptanceActorV1ProtocolSchema.parse>;

export function readNonPersonAcceptanceActorV1(
  caller: ReturnType<typeof readInitiatingActionCallerV1>,
): NonPersonAcceptanceActorV1 | undefined {
  if (caller?.kind === 'session') return { kind: 'session', sessionId: caller.sessionId };
  if (caller?.kind === 'workflowRun') return { kind: 'workflowRun', runId: caller.runId };
  return undefined;
}
const taskReturnAcceptance = defineProtocolObject({
  returnVersion: taskVersion,
  attempt: TodoClaimAttemptBindingV1ProtocolSchema,
  acceptedBy: TodoAcceptanceActorV1ProtocolSchema,
}, { policy: 'closed' });
const taskDeploymentTarget = defineProtocolObject({ environmentId: taskIdentity, projectSourceId: taskIdentity }, { policy: 'closed' });
const taskFinishMode = defineProtocolUnion([
  defineProtocolLiteral('leave_in_review'), defineProtocolLiteral('mark_completed_on_merge'),
]);
const taskFinishFields = {
  prRef: taskPullRequest,
  requireAccept: defineProtocolLiteral(true).optional(), requireCleanDeployment: defineProtocolLiteral(true).optional(),
  sentryIssueRef: TriageEntryRefV1Schema.optional(), deployTo: taskDeploymentTarget.optional(),
};
const taskFinish = defineProtocolObject({ ...taskFinishFields, kind: taskFinishMode.optional() }, { policy: 'closed' });
const taskReturnClaim = defineProtocolObject({
  kind: defineProtocolLiteral('result'), report: defineProtocolString().optional(), branch: taskIdentity.optional(),
  results: taskResults.optional(), finish: taskFinish.optional(),
}, { policy: 'closed' });
const taskHandoff = defineProtocolObject({
  ...taskFinishFields, kind: taskFinishMode, taskId: taskIdentity, attempt: TodoClaimAttemptBindingV1ProtocolSchema,
  returnVersion: taskVersion.optional(), mergeCommitSha: taskCommit.optional(), deploymentId: taskIdentity.optional(),
  deploymentOutcome: deploymentOutcome.optional(),
}, { policy: 'closed' });
export const TodoAssigneeV1ProtocolSchema = defineProtocolUnion([
  defineProtocolObject({ kind: defineProtocolLiteral('person'), accountId: taskIdentity }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('session'), sessionId: taskIdentity }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('bot'), botId: taskIdentity }, { policy: 'closed' }),
]);
export const TodoBeforeTakeV1ProtocolSchema = defineProtocolObject({
  takeKey: taskIdentity,
  state: defineProtocolUnion([defineProtocolLiteral('ready_for_review'), defineProtocolLiteral('unstarted'), defineProtocolLiteral('backlog')]),
  assignee: TodoAssigneeV1ProtocolSchema.optional(),
  owner: taskIdentity.optional(),
}, { policy: 'closed' });
type TodoBeforeTakeV1 = ReturnType<typeof TodoBeforeTakeV1ProtocolSchema.parse>;
export const TodoClaimMutationV1ProtocolSchema = defineProtocolUnion([
  defineProtocolObject({ kind: defineProtocolLiteral('take'), attemptBinding: TodoClaimAttemptBindingV1ProtocolSchema.optional(),
    replaceAttempt: TodoClaimAttemptBindingV1ProtocolSchema.optional(), takeKey: taskIdentity.optional(),
    requestChanges: defineProtocolLiteral(true).optional(), returnVersion: taskVersion.optional() }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('release'), attemptBinding: TodoClaimAttemptBindingV1ProtocolSchema.optional(),
    beforeTake: TodoBeforeTakeV1ProtocolSchema.optional(), attemptFailed: defineProtocolLiteral(true).optional() }, { policy: 'closed' }),
  taskReturnClaim,
  defineProtocolObject({ kind: defineProtocolLiteral('merge') }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('accept'), returnVersion: taskVersion }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('deployment'), deploymentId: taskIdentity,
    comparison: deploymentOutcome.optional(),
  }, { policy: 'closed' }),
]);
export type TodoClaimMutationV1 = ReturnType<typeof TodoClaimMutationV1ProtocolSchema.parse>;
const todoHold = defineProtocolObject({
  at: defineProtocolNumber(), by: TodoAssigneeV1ProtocolSchema, reason: defineProtocolString().optional(),
}, { policy: 'closed' });
const onHoldReason = defineProtocolLiteral('on_hold');
const openBlockerReason = defineProtocolLiteral('blocker_not_terminal');
const ordinaryReadinessReasons = [
  defineProtocolLiteral('task_terminal'), defineProtocolLiteral('task_review_pending'), defineProtocolLiteral('task_claimed'),
  defineProtocolLiteral('task_group'),
  defineProtocolLiteral('blocker_unreadable'),
] as const;
export const TodoReadinessReasonV1ProtocolSchema = defineProtocolUnion([...ordinaryReadinessReasons, openBlockerReason, onHoldReason]);
export const TodoReadinessV1ProtocolSchema = defineProtocolUnion([
  defineProtocolObject({ ready: defineProtocolLiteral(true) }, { policy: 'closed' }),
  defineProtocolObject({ ready: defineProtocolLiteral(false), reason: defineProtocolUnion(ordinaryReadinessReasons) }, { policy: 'closed' }),
  defineProtocolObject({ ready: defineProtocolLiteral(false), reason: openBlockerReason,
    blockerTitles: defineProtocolArray(defineProtocolString()).optional() }, { policy: 'closed' }),
  defineProtocolObject({ ready: defineProtocolLiteral(false), reason: onHoldReason, taskId: taskIdentity, hold: todoHold }, { policy: 'closed' }),
]);
export type TodoReadinessV1 = ReturnType<typeof TodoReadinessV1ProtocolSchema.parse>;
/** What moving or deleting a Task would do, and the exact graph that answer is about. */
const taskGraphPreviewTask = defineProtocolObject({
  taskId: defineProtocolString({ minLength: 1 }), title: defineProtocolString(),
}, { policy: 'closed' });
export const InternalTaskGraphPreviewV1ProtocolSchema = defineProtocolObject({
  children: defineProtocolNumber({ integer: true, minimum: 0 }),
  released: defineProtocolArray(taskGraphPreviewTask),
  revision: defineProtocolString({ minLength: 1 }),
  group: defineProtocolLiteral(true).optional(),
  parent: taskGraphPreviewTask.optional(),
  incomplete: defineProtocolLiteral(true).optional(),
}, { policy: 'closed' });
const todoClaimAttempt = asProtocolZod(TodoClaimAttemptBindingV1ProtocolSchema);
const taskCreateFacts = {
  about: z.optional(asProtocolZod(TriageEntryRefV1Schema)),
};
const taskFields = {
  notes: z.optional(z.string()), howTested: z.optional(z.string()), owner: z.optional(z.string().check(z.minLength(1))), dueAt: z.optional(z.number()),
  assignee: z.optional(asProtocolZod(TodoAssigneeV1ProtocolSchema)),
  parentId: z.optional(z.string().check(z.minLength(1))),
  discussion: z.optional(DiscussionAddressV1Schema),
  group: z.optional(z.literal(true)),
  // Personal ids retain their existing stored shape; other sources keep their
  // complete canonical identity, never a provider id stripped of its scope.
  blockedBy: z.optional(z.array(z.union([z.string().check(z.minLength(1)), asProtocolZod(TriageEntryRefV1Schema)]))),
  labels: z.optional(z.array(z.string())), links: z.optional(z.array(z.strictObject({ url: z.string(), title: z.optional(z.string()) }))),
  workSpendingLimit: z.optional(WorkSpendingLimitV1Schema),
};
/** The existing todo.<id> record, including released bare Session-key links. */
const TodoItemBodyV1Schema = lazyZodSchema(() => z.strictObject({
  ask: z.optional(z.strictObject({ to: askAccount, by: askAccount, at: z.number(),
    accessBefore: z.optional(z.enum(['none', 'view'])),
    answer: z.optional(z.enum(['taken', 'not_now'])), answeredAt: z.optional(z.number()),
    reviewHandover: z.optional(ReviewHandoverTaskReferenceV1Schema) })),
  id: z.string().check(z.minLength(1)), title: z.string(), done: z.boolean(), createdAt: z.number(), updatedAt: z.number(),
  completedAt: z.optional(z.number()), completedBy: z.optional(asProtocolZod(taskCompletionActor)),
  linkedSessions: z.optional(z.record(z.string(), linkedSession)),
  attemptBinding: z.optional(todoClaimAttempt), claimedAt: z.optional(z.number()),
  lastAttemptFailed: z.optional(z.literal(true)),
  // Outgoing workers still count toward Usage after the active claim or last return is replaced.
  formerWorkers: z.optional(z.array(z.string().check(z.minLength(1)))),
  /** A Work save retained a released attempt before anybody could take this Task. */
  workSaveEndedAttempt: z.optional(z.literal(true)),
  takeReceipt: z.optional(z.strictObject({ key: z.string().check(z.minLength(1)), requester: z.string().check(z.minLength(1)),
    base: z.optional(InternalTaskStartBaseV1Schema) })),
  /** The Home-local Workflow Run that took this Task. Reading it still requires Run access. */
  startedByWorkflowRunId: z.optional(WorkflowRunIdV1Schema),
  runLink: z.optional(z.strictObject({ sessionId: z.string().check(z.minLength(1)), runId: z.string().check(z.minLength(1)) })),
  report: z.optional(z.string()), branch: z.optional(z.string().check(z.minLength(1))), results: z.optional(asProtocolZod(taskResults)),
  /** A Workflow-created Task can offer the owner's Project when they start it. */
  startWorkspaceRefId: WorkflowWorkspaceDescriptorV1Schema.shape.workspaceRefId,
  planWorker: z.optional(z.strictObject({
    agent: z.optional(PlanStepAgentV1Schema),
    baseFromTaskId: z.optional(z.string().check(z.minLength(1))),
  })),
  /** On the root of a saved plan: which offer it came from, and a digest of the work as the agent wrote it. */
  planOrigin: z.optional(z.union([
    z.strictObject({
      sessionId: z.string().check(z.minLength(1)),
      source: z.strictObject({ kind: z.string().check(z.minLength(1)), id: z.string().check(z.minLength(1)) }),
      digest: z.string().check(z.minLength(1)),
    }),
    z.strictObject({ workflow: TodoWorkflowPlanOriginV1Schema, digest: z.string().check(z.minLength(1)) }),
  ])),
  handoff: z.optional(asProtocolZod(taskHandoff)),
  /** Every accepted return, with or without a PR. A replaced return keeps its own. */
  returnAcceptances: z.optional(asProtocolZod(defineProtocolArray(taskReturnAcceptance))),
  hold: z.optional(asProtocolZod(todoHold)),
  workSpendingLimitReachedAt: z.optional(z.number().check(z.int(), z.minimum(0))),
  workSpendingAllowedAmount: z.optional(z.number().check(z.nonnegative())),
  ...taskFields, ...taskCreateFacts, state: z.optional(TodoStateV1Schema), createdBy: z.optional(z.string().check(z.minLength(1))),
  changesRequested: z.optional(asProtocolZod(TaskLifecycleFactV1Schema)),
  creationIntent: z.optional(z.enum(['ordinary', 'adopted', 'tracker_copy'])),
  labelChange: z.optional(z.strictObject({
    version: z.number().check(z.int(), z.nonnegative()), occurredAt: z.number().check(z.int(), z.nonnegative()),
  })),
}));
export const TodoTrackerCopyAttemptV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.uuid(),
  source: z.strictObject({ pluginId: z.string().check(z.minLength(1)), localId: z.string().check(z.minLength(1)) }),
  sourceInstanceId: z.string().check(z.minLength(1)),
  kindId: z.string().check(z.minLength(1)),
  recoveryScope: z.optional(z.string().check(z.minLength(1))),
  refused: z.optional(z.literal(true)),
  addressUnavailable: z.optional(z.literal(true)),
}));

export const TodoItemV1Schema = lazyZodSchema(() => z.extend(TodoItemBodyV1Schema, {
  trackerCopyAttempt: z.optional(TodoTrackerCopyAttemptV1Schema),
  settledClaim: z.optional(z.strictObject({
    attempt: todoClaimAttempt, expectedVersion: z.optional(TaskResourceVersionV1Schema),
    returnReceipt: z.optional(z.strictObject({
      state: TodoStateV1Schema, claim: asProtocolZod(taskReturnClaim), todo: TodoItemBodyV1Schema,
    })),
  })),
}));
export const TodoItemV1StoredSchema = createStoredReadSchema(TodoItemV1Schema);
export type TodoItemV1 = z.infer<typeof TodoItemV1Schema>;

export function readTodoPlanOriginSessionIdV1(origin: TodoItemV1['planOrigin']): string | undefined {
  return origin && 'sessionId' in origin ? origin.sessionId : undefined;
}

/** Use the current Session assignee, then the origin retained with the saved plan. */
export function readTodoLeadSessionIdV1(
  todo: Readonly<Pick<TodoItemV1, 'assignee' | 'planOrigin'>>,
): string | null {
  return todo.assignee?.kind === 'session' ? todo.assignee.sessionId : readTodoPlanOriginSessionIdV1(todo.planOrigin) ?? null;
}
/** Existing todo.index order; completed tasks retain their separate newest-first list. */
export const TodoIndexV1Schema = lazyZodSchema(() => z.strictObject({
  undoneOrder: z.array(z.string()), completedOrder: z.array(z.string()),
}));
export const TodoIndexV1StoredSchema = createStoredReadSchema(TodoIndexV1Schema);
export type TodoIndexV1 = z.infer<typeof TodoIndexV1Schema>;
export const TodoCreateInputV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)), title: z.string(), ...taskFields, ...taskCreateFacts,
  state: z.optional(TodoStateV1Schema),
  createdBy: z.optional(z.string().check(z.minLength(1))),
}));
export type TodoCreateInputV1 = z.infer<typeof TodoCreateInputV1Schema>;
export const TodoItemPatchV1Schema = lazyZodSchema(() => z.strictObject({
  title: z.optional(z.string()),
  planAgent: z.optional(PlanStepAgentV1Schema),
  ...Object.fromEntries(Object.entries(taskFields).map(([key, schema]) => [key, z.nullable(schema)])) as {
    [K in keyof typeof taskFields]: z.ZodMiniNullable<(typeof taskFields)[K]>
  },
}));
export type TodoItemPatchV1 = z.infer<typeof TodoItemPatchV1Schema>;

/** Predecessor toggles preserve unknown refinements, so done owns the terminal branch. */
export function resolveTodoStateV1(todo: Pick<TodoItemV1, 'done' | 'state' | 'workSaveEndedAttempt'>): TodoStateV1 {
  if (todo.done) return todo.state === 'canceled' ? 'canceled' : 'completed';
  const terminal = todo.state === 'completed' || todo.state === 'canceled';
  const state = terminal ? 'unstarted' : (todo.state ?? 'unstarted');
  return state === 'unstarted' && todo.workSaveEndedAttempt ? 'backlog' : state;
}

/** Whether a ready Task is offered for pickup without a person's explicit Start or Take. */
export function canPickUpTodoV1(state: TodoStateV1 | undefined, ready: boolean | undefined): boolean {
  return ready === true && state !== 'backlog';
}

export function isTodoBlockerFinishedV1(state: TodoStateV1 | undefined): boolean {
  return state === 'completed' || state === 'canceled';
}

type TodoBlocker = NonNullable<TodoItemV1['blockedBy']>[number];

type TodoReadinessTask = Pick<TodoItemV1, 'id' | 'done' | 'state' | 'parentId' | 'group' | 'completedAt'>;

export function todoGroupFollowsChildrenV1(todo: TodoReadinessTask, state = resolveTodoStateV1(todo)): boolean {
  return todo.group === true && (state === 'unstarted' || state === 'started');
}

/** The same coverage the job progress line can disclose. */
export function hasCompleteTodoMembershipV1(
  ownerAccountId: string, viewerAccountId: string | undefined, incompleteOwners: ReadonlySet<string>,
): boolean {
  return ownerAccountId === viewerAccountId && !incompleteOwners.has(ownerAccountId);
}

type TodoMembershipTally = {
  begun: boolean;
  done: boolean;
  open: boolean;
  emptyGroup: boolean;
  cycle: boolean;
  completedAt?: number;
};

type TodoMembershipIndex = {
  tasks: Map<string, TodoReadinessTask>;
  children: Map<string, string[]>;
  tallies: Map<string, TodoMembershipTally>;
};

/** Display and dependency reads share one fold over authorized Tasks. */
export function createTodoStateReaderV1(
  tasks: readonly { ownerAccountId: string; todo: TodoReadinessTask }[],
  viewerWithDisplayInventory: string | undefined,
  incompleteOwners: ReadonlySet<string>,
  viewerWithBlockerInventory: string | undefined,
) {
  const owners = new Map<string, TodoMembershipIndex>();
  for (const { ownerAccountId, todo } of tasks) {
    let owner = owners.get(ownerAccountId);
    if (!owner) {
      owner = { tasks: new Map(), children: new Map(), tallies: new Map() };
      owners.set(ownerAccountId, owner);
    }
    owner.tasks.set(todo.id, todo);
    if (todo.parentId !== undefined) {
      const siblings = owner.children.get(todo.parentId) ?? [];
      siblings.push(todo.id);
      owner.children.set(todo.parentId, siblings);
    }
  }

  const tallyChildren = (owner: TodoMembershipIndex, id: string): TodoMembershipTally => {
    const known = owner.tallies.get(id);
    if (known) return known;
    const children = owner.children.get(id);
    const tally: TodoMembershipTally = {
      begun: false, done: false, open: false, emptyGroup: !children && owner.tasks.get(id)?.group === true, cycle: false,
    };
    // A membership cycle cannot establish completion.
    owner.tallies.set(id, { ...tally, cycle: true });
    for (const childId of children ?? []) {
      const child = owner.tasks.get(childId)!;
      const childState = resolveTodoStateV1(child);
      // The group's own mark is independent of the work inside it.
      if (!child.group && childState !== 'canceled') {
        if (childState === 'completed') {
          tally.done = true;
          if (child.completedAt !== undefined) tally.completedAt = Math.max(tally.completedAt ?? child.completedAt, child.completedAt);
        } else {
          tally.open = true;
          if (childState === 'started' || childState === 'ready_for_review') tally.begun = true;
        }
      }
      const nested = tallyChildren(owner, childId);
      tally.done ||= nested.done;
      tally.begun ||= nested.begun;
      tally.open ||= nested.open;
      tally.emptyGroup ||= nested.emptyGroup;
      tally.cycle ||= nested.cycle;
      if (nested.completedAt !== undefined) tally.completedAt = Math.max(tally.completedAt ?? nested.completedAt, nested.completedAt);
    }
    owner.tallies.set(id, tally);
    return tally;
  };

  return {
    display(ownerAccountId: string, taskId: string): { state: TodoStateV1; completedAt?: number } | undefined {
      const owner = owners.get(ownerAccountId);
      const root = owner?.tasks.get(taskId);
      if (!owner || !root) return undefined;
      const state = resolveTodoStateV1(root);
      if (!todoGroupFollowsChildrenV1(root, state)) return { state, completedAt: root.completedAt };

      const tally = tallyChildren(owner, taskId);
      if (tally.done && !tally.open && !tally.cycle && hasCompleteTodoMembershipV1(ownerAccountId, viewerWithDisplayInventory, incompleteOwners)) {
        return { state: 'completed', completedAt: tally.completedAt };
      }
      return { state: tally.begun || tally.done ? 'started' : state };
    },
    blocker(ownerAccountId: string, taskId: string): TodoStateV1 | undefined {
      const owner = owners.get(ownerAccountId);
      const root = owner?.tasks.get(taskId);
      if (!owner || !root) return undefined;
      if (!root.group) return resolveTodoStateV1(root);

      const complete = ownerAccountId === viewerWithBlockerInventory;
      if (complete && incompleteOwners.has(ownerAccountId)) return undefined;
      const tally = tallyChildren(owner, taskId);
      if (tally.open || (complete && tally.emptyGroup)) return 'unstarted';
      return complete && !tally.cycle ? 'completed' : undefined;
    },
  };
}

/** Evaluate only admitted blocker states. Missing and unreadable blockers remain unresolved. */
export function resolveTodoReadinessV1(todo: Pick<TodoItemV1, 'done' | 'state' | 'attemptBinding' | 'blockedBy' | 'group'>,
  graph: {
    blockerState: (blocker: TodoBlocker, source: Pick<TodoItemV1, 'blockedBy'>) => TodoStateV1 | undefined;
    blockerDisplay?: (blocker: TodoBlocker) => Readonly<{ key: string; title: string }> | undefined;
    ancestors?: readonly Pick<TodoItemV1, 'blockedBy'>[] | null;
    hold: () => { taskId: string; hold: NonNullable<TodoItemV1['hold']> } | 'unreadable' | undefined;
  }): TodoReadinessV1 {
  if (todo.done) return { ready: false, reason: 'task_terminal' };
  const hold = graph.hold();
  if (hold === 'unreadable') return { ready: false, reason: 'blocker_unreadable' };
  if (hold !== undefined) return { ready: false, reason: 'on_hold', ...hold };
  if (todo.group) return { ready: false, reason: 'task_group' };
  if (graph.ancestors === null) return { ready: false, reason: 'blocker_unreadable' };
  let blocked = false;
  let titles: Map<string, string> | undefined;
  for (const source of [todo, ...(graph.ancestors ?? [])]) {
    for (const blocker of source.blockedBy ?? []) {
      const state = graph.blockerState(blocker, source);
      if (state === undefined) return { ready: false, reason: 'blocker_unreadable' };
      if (isTodoBlockerFinishedV1(state)) continue;
      blocked = true;
      const display = graph.blockerDisplay?.(blocker);
      if (display !== undefined) (titles ??= new Map()).set(display.key, display.title);
    }
  }
  if (blocked) return { ready: false, reason: 'blocker_not_terminal',
    ...(titles === undefined ? {} : { blockerTitles: [...titles.values()] }) };
  if (resolveTodoStateV1(todo) === 'ready_for_review') return { ready: false, reason: 'task_review_pending' };
  return todo.attemptBinding ? { ready: false, reason: 'task_claimed' } : { ready: true };
}

/**
 * Reuse the requester's own loose work. Readable work in progress, on hold,
 * or awaiting review also participates in the decision.
 */
export function selectTodoOutsideTakeV1<T extends Readonly<{
  todo: Pick<TodoItemV1, 'id' | 'done' | 'parentId' | 'group' | 'about' | 'assignee' | 'owner'
    | 'attemptBinding' | 'hold' | 'state' | 'workSaveEndedAttempt'>;
  ownerAccountId: string;
  access?: TaskResourceV1['access'];
}>>(inventory: readonly T[], requesterAccountId: string, about: TriageEntryRefV1,
  readReadiness?: (candidate: T) => TodoReadinessV1 | undefined,
  placement?: Readonly<{ looseOnly: true }>): Readonly<{ kind: 'choices'; candidates: readonly T[] }>
  | Readonly<{ kind: 'selected'; candidate: T; loose: boolean }>
  | Readonly<{ kind: 'none' }> {
  const parents = new Set<string>();
  for (const { todo, ownerAccountId } of inventory) {
    if (todo.parentId !== undefined) parents.add(buildTaskAddressKeyV1({ ownerAccountId, taskId: todo.parentId }));
  }
  const isParent = ({ todo, ownerAccountId }: T) => parents.has(buildTaskAddressKeyV1({ ownerAccountId, taskId: todo.id }));
  const isLoose = (row: T) => row.ownerAccountId === requesterAccountId && row.todo.parentId === undefined
    && !isParent(row) && (readTodoResponsibleAccountIdV1(row.todo) ?? requesterAccountId) === requesterAccountId;
  const candidates = inventory.filter(row => {
    const { todo, access } = row;
    if (placement?.looseOnly && !isLoose(row)) return false;
    if (todo.done || todo.about === undefined || !sameTriageEntryReference(todo.about, about)
      || todo.group || (!todo.attemptBinding && isParent(row))) return false;
    if ((isLoose(row) && access !== 'view') || todo.attemptBinding || todo.hold || resolveTodoStateV1(todo) === 'ready_for_review') return true;
    const readiness = readReadiness?.(row);
    return readiness?.ready === false && readiness.reason === 'on_hold';
  });
  if (candidates.length > 1) return { kind: 'choices', candidates };
  const candidate = candidates[0];
  if (candidate === undefined) return { kind: 'none' };
  return { kind: 'selected', candidate, loose: isLoose(candidate) };
}

/** A different attempt needs an explicit replacement to take active or returned work. */
export function readTodoOutsideTakeWorkBlockV1(readiness: TodoReadinessV1 | undefined) {
  if (readiness?.ready !== false) return undefined;
  const { reason } = readiness;
  return reason === 'task_claimed' || reason === 'task_review_pending' ? reason : undefined;
}

export type TodoClaimObservationV1 =
  | Readonly<{ kind: 'run_terminal'; sessionId: string; runId: string }>
  | Readonly<{ kind: 'host_lost'; sessionId: string; observedAt: number }>
  | Readonly<{ kind: 'question_pending'; sessionId: string; runId?: string }>;

/** The read projection never changes the durable row or treats absence as loss. */
export function deriveTodoClaimReleaseV1(claim: Pick<TodoItemV1, 'attemptBinding' | 'claimedAt'>,
  fact: TodoClaimObservationV1 | undefined): 'run_terminal' | 'host_lost' | null {
  const binding = claim.attemptBinding;
  if (!binding || !fact || fact.sessionId !== binding.sessionId) return null;
  if (fact.kind === 'run_terminal' && fact.runId === binding.runId) return 'run_terminal';
  if (fact.kind === 'host_lost' && claim.claimedAt !== undefined && fact.observedAt >= claim.claimedAt) return 'host_lost';
  return null;
}

export function readTodoClaimedSessionIdV1(claim: Readonly<{
  attemptBinding?: Readonly<{ sessionId: string }>;
  claimedAt?: number;
}> | undefined): string | undefined {
  return claim?.claimedAt === undefined ? undefined : claim.attemptBinding?.sessionId;
}

/** A worker had this Task and left it: returned, handed over, released, or stopped by a cancelled or finished Task. */
export function hasTodoEarlierWorkV1(todo: Readonly<{
  group?: boolean;
  settledClaim?: unknown;
  lastReturned?: unknown;
  formerWorkers?: readonly string[];
  hadEarlierWorker?: true;
}>): boolean {
  return !todo.group && (todo.settledClaim !== undefined || todo.lastReturned !== undefined || todo.hadEarlierWorker === true
    || (todo.formerWorkers?.length ?? 0) > 0);
}

/** Status comes from the current worker, or from the Task itself once a worker had it and left it.
 * A saved Job without a worker or earlier work gets status from its designated lead.
 * A null worker or lead address means the designated Session could not be resolved. */
export function selectTodoStatusSessionsV1<T>(
  claimed: T | null | undefined,
  readLinkedSessions: () => readonly T[],
  hasEarlierWork?: boolean,
  savedJobLead?: T | null,
): readonly T[] {
  if (claimed !== undefined) return claimed === null ? [] : [claimed];
  if (hasEarlierWork) return [];
  if (savedJobLead !== undefined) return savedJobLead === null ? [] : [savedJobLead];
  return readLinkedSessions();
}

// Existing Homes accept opaque Take keys. Older strict readers never request the extra reply fields.
const giveBackTakeKeyPrefix = 'give-back-v1:';
export function makeTodoGiveBackTakeKeyV1(key: string): string {
  return giveBackTakeKeyPrefix + key;
}

export function isTodoGiveBackTakeKeyV1(key: string | undefined): boolean {
  return key?.startsWith(giveBackTakeKeyPrefix) === true;
}

export function readTodoBeforeTakeV1(todo: TodoItemV1, takeKey: string): TodoBeforeTakeV1 | undefined {
  if (todo.attemptBinding) return undefined;
  const state = resolveTodoStateV1(todo);
  if (state !== 'ready_for_review' && state !== 'unstarted' && state !== 'backlog') return undefined;
  const { assignee, owner } = todo;
  return { takeKey, state, ...(assignee === undefined ? {} : { assignee }),
    ...(assignee?.kind === 'person' && owner !== undefined ? { owner } : {}) };
}

export function projectTodoLastReturnV1(settled: TodoItemV1['settledClaim']) {
  if (!settled) return undefined;
  return settled.expectedVersion === undefined
    ? { by: settled.attempt, version: 0, addedAtSave: true as const }
    : { by: settled.attempt, version: settled.expectedVersion + 1 };
}

export function readAcceptableTodoReturnV1(todo: Pick<TodoItemV1, 'id' | 'attemptBinding' | 'handoff'>,
  returned: ReturnType<typeof projectTodoLastReturnV1>, returnVersion: number | undefined) {
  if (!returned || todo.attemptBinding || returned.version !== returnVersion) return undefined;
  const handoff = todo.handoff;
  if (handoff && (handoff.taskId !== todo.id || handoff.returnVersion !== returnVersion
    || !sameTodoAttempt(handoff.attempt, returned.by))) return undefined;
  return returned;
}

/** Bind work that has already been admitted to a Session attempt. */
export function bindTodoClaimV1(todo: TodoItemV1, attemptBinding: TodoClaimAttemptBindingV1, now: number): TodoItemV1 {
  return { ...transitionTodoItemV1(todo, 'started', now), attemptBinding, claimedAt: now,
    assignee: { kind: 'session', sessionId: attemptBinding.sessionId } };
}

/** Match only the caller's known Sessions, oldest remembered first. */
export function matchTodoFormerWorkerSessionsV1(
  { formerWorkers }: Readonly<{ formerWorkers?: readonly string[] }>,
  ownSessionIds: Iterable<string>,
): string[] {
  if (!formerWorkers?.length) return [];
  const ownIdsByDigest = new Map(Array.from(ownSessionIds, id => [digestTodoWorkerSessionIdV1(id), id] as const));
  return formerWorkers.flatMap(digest => {
    const id = ownIdsByDigest.get(digest);
    return id === undefined ? [] : [id];
  });
}

/** Record an outgoing worker through the Task owner. */
export function rememberTodoWorker(todo: TodoItemV1, attempt: TodoClaimAttemptBindingV1 | undefined): void {
  if (!attempt) return;
  const digest = digestTodoWorkerSessionIdV1(attempt.sessionId);
  const remembered = todo.formerWorkers ?? [];
  if (remembered.at(-1) === digest) return;
  todo.formerWorkers = [...remembered.filter(worker => worker !== digest), digest];
}

export function handoverTodoSavedLeadV1(todo: TodoItemV1, assignee: Extract<TodoItemV1['assignee'], { kind: 'session' }>,
  choosingForOwner: boolean, now: number): TodoItemV1 {
  const updated = { ...updateTodoItemV1(todo, {}, now), assignee };
  if (!todo.group) return updated;
  // A group cannot be claimed. Its worker history keeps the owning Account's leads, latest at the end.
  if (!updated.formerWorkers?.length) {
    const previousLead = readTodoLeadSessionIdV1(todo);
    if (previousLead !== null) rememberTodoWorker(updated, { sessionId: previousLead });
  }
  if (choosingForOwner) {
    rememberTodoWorker(updated, assignee);
  }
  return updated;
}

/** Takes the Task from the Session that had it. A job keeps its lead, and whoever was only assigned stays. */
function clearTodoWorkerAssignee(todo: TodoItemV1, attempt: TodoClaimAttemptBindingV1 | undefined): void {
  if (!todo.group && attempt && todo.assignee?.kind === 'session' && todo.assignee.sessionId === attempt.sessionId) delete todo.assignee;
}

/** Take and release keep the last published result. A new result replaces it whole, so two attempts' facts never mix. */
export function transitionTodoClaimV1(todo: TodoItemV1, state: TodoStateV1,
  claim: Extract<TodoClaimMutationV1, { kind: 'take' | 'release' | 'result' }>,
  claimant: TodoClaimAttemptBindingV1 | undefined, readiness: TodoReadinessV1 | undefined, now: number, serverId: string,
  completedBy?: TodoCompletionActorV1):
  { ok: true; todo: TodoItemV1 } | { ok: false; reason: 'invalid_input' | 'task_claim_lost' | 'task_not_ready' | Extract<TodoReadinessV1, { ready: false }>['reason'] } {
  if (claim.kind === 'take') {
    if (state !== 'started') return { ok: false, reason: 'invalid_input' };
    const attemptBinding = claim.attemptBinding ?? claimant;
    if (!attemptBinding) return { ok: false, reason: 'task_claim_lost' };
    if (claim.returnVersion !== undefined
      && !readAcceptableTodoReturnV1(todo, projectTodoLastReturnV1(todo.settledClaim), claim.returnVersion)) {
      return { ok: false, reason: 'task_claim_lost' };
    }
    const previousAttempt = todo.attemptBinding ?? todo.settledClaim?.attempt;
    if (claim.replaceAttempt && !sameTodoAttempt(claim.replaceAttempt, previousAttempt)) {
      return { ok: false, reason: 'task_claim_lost' };
    }
    const reason = readiness?.ready === false ? readiness.reason : undefined;
    const canReplace = claim.replaceAttempt && readTodoOutsideTakeWorkBlockV1(readiness) !== undefined;
    if (readiness?.ready !== true && !canReplace) {
      if (claim.takeKey !== undefined && reason !== undefined
        && (['task_claimed', 'on_hold', 'task_review_pending'] as readonly string[]).includes(reason)) return { ok: false, reason };
      return { ok: false, reason: 'task_not_ready' };
    }
    const updated = bindTodoClaimV1(todo, attemptBinding, now);
    if (todo.attemptBinding?.sessionId !== attemptBinding.sessionId) rememberTodoWorker(updated, todo.attemptBinding);
    const previousSessionId = previousAttempt?.sessionId;
    if (previousSessionId !== undefined && previousSessionId !== attemptBinding.sessionId) {
      const links = todo.linkedSessions ?? {};
      const alreadyLinked = Object.hasOwn(links, previousSessionId) || Object.values(links).some(({ session }) =>
        session?.serverId === serverId && session.sessionId === previousSessionId);
      // The old attempt supplies a Session ID, but no account or title. Use the existing bare link.
      if (!alreadyLinked) updated.linkedSessions = { ...links, [previousSessionId]: { title: '', linkedAt: now } };
    }
    delete updated.takeReceipt;
    delete updated.startedByWorkflowRunId;
    return { ok: true, todo: updated };
  }
  if (claim.kind === 'result') {
    if (state !== 'ready_for_review' && state !== 'completed') return { ok: false, reason: 'invalid_input' };
    if (!sameTodoAttempt(claimant, todo.attemptBinding)) return { ok: false, reason: 'task_claim_lost' };
  } else {
    if (state !== 'unstarted' || !todo.attemptBinding) return { ok: false, reason: 'invalid_input' };
    if (claim.attemptBinding && !sameTodoAttempt(claim.attemptBinding, todo.attemptBinding)) return { ok: false, reason: 'task_claim_lost' };
    if (claim.attemptFailed && (claimant?.runId === undefined || !sameTodoAttempt(claimant, todo.attemptBinding))) {
      return { ok: false, reason: 'task_claim_lost' };
    }
  }
  const beforeTake = claim.kind === 'release' ? claim.beforeTake : undefined;
  if (claim.kind === 'release' && beforeTake && (!claim.attemptBinding || claim.attemptFailed)) return { ok: false, reason: 'invalid_input' };
  const updated = transitionTodoItemV1(todo, beforeTake?.state ?? state, now, completedBy);
  delete updated.attemptBinding;
  delete updated.claimedAt;
  delete updated.takeReceipt;
  if (claim.kind === 'result') {
    delete updated.handoff;
    delete updated.report;
    delete updated.branch;
    delete updated.runLink;
    delete updated.results;
    rememberTodoWorker(updated, todo.settledClaim?.attempt);
    delete updated.settledClaim;
    if (claim.results !== undefined) updated.results = claim.results;
    const { sessionId, runId } = todo.attemptBinding!;
    Object.assign(updated, claim.report === undefined ? {} : { report: claim.report },
      claim.branch === undefined ? {} : { branch: claim.branch }, runId === undefined ? {} : { runLink: { sessionId, runId } });
  } else {
    rememberTodoWorker(updated, todo.attemptBinding);
    delete updated.startedByWorkflowRunId;
    if (beforeTake) {
      if (beforeTake.state === 'ready_for_review') {
        const returned = projectTodoLastReturnV1(updated.settledClaim);
        if (!readAcceptableTodoReturnV1(updated, returned, returned?.version)) return { ok: false, reason: 'invalid_input' };
      }
      if (beforeTake.assignee === undefined) delete updated.assignee;
      else updated.assignee = beforeTake.assignee;
      if (beforeTake.assignee?.kind === 'person') {
        if (beforeTake.owner === undefined) delete updated.owner;
        else updated.owner = beforeTake.owner;
      }
    } else {
      clearTodoWorkerAssignee(updated, todo.attemptBinding);
      if (claim.attemptFailed) updated.lastAttemptFailed = true;
    }
  }
  return { ok: true, todo: updated };
}

export function sameTodoAttempt(a: TodoClaimAttemptBindingV1 | undefined, b: TodoClaimAttemptBindingV1 | undefined): boolean {
  return a !== undefined && b !== undefined && a.sessionId === b.sessionId && a.runId === b.runId;
}

export function matchesTodoActiveTakeV1({ todo, requester, attempt }: Readonly<{
  todo: TodoItemV1; requester: string; attempt: TodoClaimAttemptBindingV1;
}>): boolean {
  return todo.takeReceipt?.requester === requester
    && sameTodoAttempt(todo.attemptBinding, attempt) && resolveTodoStateV1(todo) === 'started';
}

/** A replay must identify the exact Take, even when two people chose the same Session. */
export function matchesTodoTakeIdentityV1({ todo, key, requester, attempt }: Readonly<{
  todo: TodoItemV1; key: string; requester: string; attempt: TodoClaimAttemptBindingV1;
}>): boolean {
  return todo.takeReceipt?.key === key && matchesTodoActiveTakeV1({ todo, requester, attempt });
}

export function matchesTodoTakeReplayV1(input: Parameters<typeof matchesTodoTakeIdentityV1>[0] & Readonly<{
  version: number; expectedVersion: number;
}>): boolean {
  // A retry can carry either its original CAS or a fresh read of the same active claim.
  return (input.version === input.expectedVersion || input.version === input.expectedVersion + 1)
    && matchesTodoTakeIdentityV1(input);
}

/** Return replays use the committed revision before consulting the active attempt or any linked evidence. */
export function readTodoClaimResultReplayV1(input: Readonly<{
  todo: TodoItemV1; version: number; expectedVersion: number; state: TodoStateV1;
  claim: Extract<TodoClaimMutationV1, { kind: 'result' }>; claimant: TodoClaimAttemptBindingV1;
}>): { todo: TodoItemV1; version: number } | null {
  const { todo, version, expectedVersion, state, claim, claimant } = input;
  const settled = todo.settledClaim;
  if (settled?.expectedVersion !== expectedVersion || !sameTodoAttempt(settled.attempt, claimant)) return null;
  if (settled.returnReceipt) {
    const { results: _incoming, ...request } = claim;
    const { results: _saved, ...committed } = settled.returnReceipt.claim;
    if (settled.returnReceipt.state !== state
      || !sameStrictJsonValue(request, committed, { omitUndefinedObjectMembers: true })) return null;
    return { todo: { ...settled.returnReceipt.todo, settledClaim: settled }, version: expectedVersion + 1 };
  }

  // Older returns have no saved snapshot and can only be replayed at their original revision.
  if (version !== expectedVersion + 1 || todo.attemptBinding || resolveTodoStateV1(todo) !== state
    || claim.results !== undefined || claim.report !== todo.report
    || (claim.branch !== todo.branch && !(claim.finish && claim.branch === undefined))) return null;
  const handoff = claim.finish && { ...claim.finish, taskId: todo.id, attempt: claimant };
  return sameStrictJsonValue(todo.handoff ?? null, handoff ?? null, { omitUndefinedObjectMembers: true }) ? { todo, version } : null;
}
/** The Responsible person survived the old person-assignee representation. */
export function readTodoResponsibleAccountIdV1(todo: Pick<TodoItemV1, 'assignee' | 'owner'>): string | undefined {
  return todo.assignee?.kind === 'person' ? todo.assignee.accountId : todo.owner;
}

export function isTodoResponsibleOrAskedV1(todo: Readonly<Pick<TodoItemV1, 'assignee' | 'owner' | 'ask'>>, accountId: string): boolean {
  return readTodoResponsibleAccountIdV1(todo) === accountId
    || (todo.ask?.to === accountId && todo.ask.answer === undefined);
}

function normalizeTodoResponsiblePerson(todo: TodoItemV1): TodoItemV1 {
  if (todo.assignee?.kind !== 'person') return todo;
  const { assignee, ...rest } = todo;
  return { ...rest, owner: assignee.accountId };
}

export function isSupersededTodoClaimV1(todo: TodoItemV1, claimant: TodoClaimAttemptBindingV1): boolean {
  return !sameTodoAttempt(claimant, todo.attemptBinding ?? todo.settledClaim?.attempt);
}

/** A new Agent choice must leave a Task's existing work and agreements intact. */
export function canChooseTodoPlanAgentV1(todo: TodoItemV1): boolean {
  const state = resolveTodoStateV1(todo);
  return (state === 'unstarted' || state === 'backlog') && !todo.group && !todo.attemptBinding
    && !hasTodoEarlierWorkV1(todo) && Object.keys(todo.linkedSessions ?? {}).length === 0
    && todo.assignee?.kind !== 'session' && readTodoResponsibleAccountIdV1(todo) === undefined
    && !(todo.ask && todo.ask.answer === undefined);
}

function responsibleFromInput(assignee: TodoItemPatchV1['assignee'], owner: TodoItemPatchV1['owner']) {
  if (assignee && assignee.kind !== 'person') throw new TodoSessionLinkErrorV1('invalid_input');
  return assignee?.kind === 'person' ? assignee.accountId : owner === undefined && assignee === null ? null : owner;
}

export function changeTodoAskV1(todo: TodoItemV1, change: TodoAskChangeV1, accountId: string, now: number):
  { ok: true; todo: TodoItemV1 } | { ok: false; reason: 'task_ask_not_open' | 'task_ask_not_recipient' | 'task_ask_not_asker' } {
  if (typeof change === 'object') {
    return { ok: true, todo: openTodoAsk(todo, change.ask, accountId, now, change.accessBefore, change.reviewHandover) };
  }
  const ask = todo.ask;
  if (!ask) return { ok: false, reason: 'task_ask_not_open' };
  const isAsker = accountId === ask.by;
  if (ask.answer !== undefined && !(change === 'take_back' && (
    ask.answer === 'not_now' || (ask.answer === 'taken' && isAsker && todo.owner === ask.to)
  ))) return { ok: false, reason: 'task_ask_not_open' };
  const updated = { ...normalizeTodoResponsiblePerson(todo), updatedAt: now };
  if (change === 'take_back') {
    if (!isAsker) return { ok: false, reason: 'task_ask_not_asker' };
    if (updated.owner === ask.to) updated.owner = ask.by;
    delete updated.ask;
    return { ok: true, todo: updated };
  }
  if (accountId !== ask.to) return { ok: false, reason: 'task_ask_not_recipient' };
  updated.ask = { ...ask, answer: change === 'take' ? 'taken' : 'not_now', answeredAt: now };
  if (change === 'not_now') {
    if (updated.owner === ask.to) updated.owner = ask.by;
    return { ok: true, todo: updated };
  }
  updated.owner = ask.to;
  const state = resolveTodoStateV1(updated);
  return { ok: true, todo: state === 'backlog' || state === 'unstarted' ? transitionTodoItemV1(updated, 'started', now) : updated };
}

/** Asking the same person again keeps what they could open before the first question. */
function openTodoAsk(todo: TodoItemV1, to: string, by: string, at: number,
  accessBefore = todo.ask?.by === by && todo.ask.to === to ? todo.ask.accessBefore : undefined,
  reviewHandover?: ReviewHandoverTaskReferenceV1): TodoItemV1 {
  return { ...todo, ask: { to, by, at, ...(accessBefore === undefined ? {} : { accessBefore }),
    ...(reviewHandover === undefined ? {} : { reviewHandover }) }, updatedAt: at };
}

function updateAskForResponsibleChange(todo: TodoItemV1, previousOwner: string | undefined, accountId: string | undefined, now: number) {
  if (todo.owner === previousOwner) return todo;
  const ask = todo.ask;
  if (ask?.accessBefore !== undefined && ask.by !== accountId && ask.answer !== 'taken') return todo;
  if (todo.owner !== undefined && accountId !== undefined && todo.owner !== accountId) {
    return openTodoAsk(todo, todo.owner, accountId, now);
  }
  delete todo.ask;
  return todo;
}

export function createTodoItemV1(input: TodoCreateInputV1, now: number, completedBy?: TodoCompletionActorV1): TodoItemV1 {
  const { assignee, owner: inputOwner, howTested, ...fields } = TodoCreateInputV1Schema.parse(input);
  const owner = responsibleFromInput(assignee, inputOwner) ?? undefined;
  const test = howTested?.trim();
  return transitionTodoItemV1({ ...fields, ...(owner === undefined ? {} : { owner }),
    creationIntent: fields.about === undefined ? 'ordinary' : 'adopted',
    ...(test ? { howTested: test } : {}), state: 'unstarted', done: false,
    createdAt: now, updatedAt: now, linkedSessions: {} }, fields.state ?? 'unstarted', now, completedBy);
}
export function updateTodoItemV1(todo: TodoItemV1, patch: TodoItemPatchV1, now: number, accountId?: string): TodoItemV1 {
  const updated = { ...normalizeTodoResponsiblePerson(TodoItemV1StoredSchema.parse(todo)), updatedAt: now };
  const { assignee, planAgent, ...fields } = TodoItemPatchV1Schema.parse(patch);
  if (planAgent !== undefined) {
    if (assignee !== undefined || updated.assignee?.kind !== 'bot' || !canChooseTodoPlanAgentV1(updated)) {
      throw new TodoSessionLinkErrorV1('invalid_input');
    }
    updated.planWorker = { ...updated.planWorker, agent: planAgent };
    delete updated.assignee;
  }
  if (assignee?.kind === 'bot') {
    const state = resolveTodoStateV1(updated);
    if ((updated.group && updated.assignee?.kind === 'session') || updated.attemptBinding !== undefined
      || state === 'ready_for_review' || isTodoBlockerFinishedV1(state)) {
      throw new TodoSessionLinkErrorV1('invalid_input');
    }
    updated.assignee = assignee;
  } else {
    fields.owner = responsibleFromInput(assignee, fields.owner);
  }
  if (typeof fields.howTested === 'string') fields.howTested = fields.howTested.trim() || null;
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (value === null) delete updated[key as keyof TodoItemV1];
    else Object.assign(updated, { [key]: value });
  }
  if (fields.workSpendingLimit !== undefined
    && !sameStrictJsonValue(todo.workSpendingLimit ?? null, updated.workSpendingLimit ?? null)) {
    delete updated.workSpendingLimitReachedAt;
    delete updated.workSpendingAllowedAmount;
    if (todo.workSpendingLimitReachedAt !== undefined && updated.hold?.at === todo.workSpendingLimitReachedAt) {
      delete updated.hold;
    }
  }
  return TodoItemV1Schema.parse(updateAskForResponsibleChange(updated, readTodoResponsibleAccountIdV1(todo), accountId, now));
}
export function transitionTodoItemV1(todo: TodoItemV1, state: TodoStateV1, now: number, completedBy?: TodoCompletionActorV1): TodoItemV1 {
  const updated = { ...normalizeTodoResponsiblePerson(TodoItemV1StoredSchema.parse(todo)), state: TodoStateV1Schema.parse(state), updatedAt: now };
  delete updated.workSaveEndedAttempt;
  if (state !== 'unstarted') delete updated.lastAttemptFailed;
  updated.done = state === 'completed' || state === 'canceled';
  if (state === 'canceled') clearTodoWorkerAssignee(updated, todo.attemptBinding ?? todo.settledClaim?.attempt);
  if (updated.done || state === 'ready_for_review') {
    rememberTodoWorker(updated, updated.attemptBinding);
    delete updated.attemptBinding;
    delete updated.takeReceipt;
    delete updated.claimedAt;
  } else if (updated.attemptBinding === undefined) delete updated.startedByWorkflowRunId;
  if (updated.done) updated.completedAt = todo.done ? (todo.completedAt ?? now) : now;
  else delete updated.completedAt;
  const completionActor = state !== 'completed' ? undefined
    : resolveTodoStateV1(todo) !== 'completed' ? completedBy
    : todo.completedAt === undefined ? undefined : todo.completedBy;
  if (completionActor === undefined) delete updated.completedBy;
  else updated.completedBy = completionActor;
  return TodoItemV1Schema.parse(updated);
}
export const TodoSessionLinkInputV1Schema = lazyZodSchema(() => z.strictObject({
  scope: z.optional(scopeIdentity), taskId: z.string().check(z.minLength(1)), session: z.strictObject({
    serverId: z.optional(scopeIdentity.shape.serverId), accountId: z.optional(scopeIdentity.shape.accountId),
    sessionId: z.string().check(z.minLength(1)),
  }),
  linked: z.optional(z.boolean()), ownerAccountId: z.optional(z.string().check(z.minLength(1))),
}));
export type TodoSessionLinkInputV1 = z.infer<typeof TodoSessionLinkInputV1Schema>;
export type ResolvedTodoSessionLinkInputV1 = Omit<TodoSessionLinkInputV1, 'scope' | 'session'> & Readonly<{
  scope: z.infer<typeof scopeIdentity>; session: z.infer<typeof sessionIdentity>;
}>;
const linkRefusalReason = lazyZodSchema(() => z.union([TaskResourceErrorV1Schema,
  z.enum(['task_deleted', 'task_scope_mismatch', 'invalid_input', 'task_resource_unsupported', 'recipient_key_pending', 'resource_encryption_material_unavailable', 'task_content_invalid']),
]));
type LinkRefusalReason = z.infer<typeof linkRefusalReason>;
export const TodoSessionLinkOutputV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('linked') }),
  z.strictObject({ status: z.literal('unlinked') }),
  z.strictObject({ status: z.literal('unavailable') }),
  z.strictObject({ status: z.literal('refused'), reason: linkRefusalReason }),
  z.strictObject({ status: z.literal('unknown'), reason: z.literal('task_link_failed') }),
]));
export type TodoSessionLinkOutputV1 = z.infer<typeof TodoSessionLinkOutputV1Schema>;
export class TodoSessionLinkErrorV1 extends Error {
  constructor(readonly code: LinkRefusalReason | 'task_link_failed', readonly cause?: unknown) {
    super(code); this.name = 'TodoSessionLinkError';
  }
}
/** Omitted qualifiers come only from the authenticated host invocation. Explicit Session destinations stay qualified. */
export function resolveTodoSessionLinkInputV1(input: TodoSessionLinkInputV1,
  scope: ResolvedTodoSessionLinkInputV1['scope']): ResolvedTodoSessionLinkInputV1 {
  if (input.scope && (input.scope.serverId !== scope.serverId || input.scope.accountId !== scope.accountId)) {
    throw new TodoSessionLinkErrorV1('task_scope_mismatch');
  }
  return { ...input, scope, session: { serverId: input.session.serverId ?? scope.serverId,
    accountId: input.session.accountId ?? scope.accountId, sessionId: input.session.sessionId } };
}
export type TodoSessionLinkJsonPortV1 = Readonly<{
  read: () => Promise<Readonly<{ value: unknown; version: number }>>;
  compareAndSet: (value: unknown, version: number) => Promise<
    | Readonly<{ success: true; version: number }>
    | Readonly<{ success: false; value: unknown; version: number }>>;
}>;
/** Existing length-prefixed identity; persisted keys do not change in this extraction. */
export function buildTodoSessionLinkKeyV1(session: ResolvedTodoSessionLinkInputV1['session']): string {
  return [session.serverId, session.accountId, session.sessionId].map(part => `${part.length}:${part}`).join('');
}
export function buildTodoSessionLinkValueV1(session: ResolvedTodoSessionLinkInputV1['session'], title: string, linkedAt: number) {
  return { title, linkedAt, session };
}
/** One semantic KV/CAS owner for updating links on existing Tasks. Never marks Done. */
export async function applyTodoSessionLinkV1(input: ResolvedTodoSessionLinkInputV1, port: TodoSessionLinkJsonPortV1,
  options: Readonly<{ requireCurrent: () => void; title?: string; publish?: (todo: TodoItemV1, version: number) => void }>): Promise<void> {
  const check = options.requireCurrent;
  const key = buildTodoSessionLinkKeyV1(input.session);
  const linked = input.linked !== false;
  const readLinkState = (row: Awaited<ReturnType<TodoSessionLinkJsonPortV1['read']>>) => {
    if (row.value === null) throw new TodoSessionLinkErrorV1('task_deleted');
    const todo = TodoItemV1StoredSchema.parse(row.value);
    if (todo.id !== input.taskId) throw new TodoSessionLinkErrorV1('task_link_failed');
    check();
    const predecessor = todo.linkedSessions?.[input.session.sessionId];
    const bareMatches = input.scope.serverId === input.session.serverId
      && (input.ownerAccountId ?? input.scope.accountId) === input.session.accountId && predecessor && predecessor.session === undefined;
    const qualifiedMatches = todo.linkedSessions?.[key]?.session !== undefined;
    const matches = linked ? qualifiedMatches || bareMatches : !qualifiedMatches && !bareMatches;
    return { todo, bareMatches, qualifiedMatches, matches };
  };
  try {
    check(); let row = await port.read(); check();
    while (true) {
      const { todo, bareMatches, qualifiedMatches, matches } = readLinkState(row);
      if (matches) { options.publish?.(todo, row.version); return; }
      const linkedSessions = { ...todo.linkedSessions };
      const now = Date.now();
      if (linked) linkedSessions[key] = buildTodoSessionLinkValueV1(input.session, options.title ?? todo.title, now);
      else {
        if (qualifiedMatches) delete linkedSessions[key];
        if (bareMatches) delete linkedSessions[input.session.sessionId];
      }
      const updated: TodoItemV1 = { ...todo, updatedAt: now, linkedSessions };
      const value = retainStoredFields(row.value, todo, updated);
      check();
      let result: Awaited<ReturnType<TodoSessionLinkJsonPortV1['compareAndSet']>>;
      try {
        result = await port.compareAndSet(value, row.version);
      } catch (error) {
        let confirmed;
        try {
          check();
          const receipt = await port.read();
          const state = readLinkState(receipt);
          if (state.matches) confirmed = { todo: state.todo, version: receipt.version };
        } catch {
          throw error;
        }
        if (!confirmed) throw error;
        options.publish?.(confirmed.todo, confirmed.version);
        return;
      }
      check();
      if (result.success) { options.publish?.(updated, result.version); return; }
      row = result;
    }
  } catch (error) {
    if (error instanceof TodoSessionLinkErrorV1) throw error;
    const refusal = linkRefusalReason.safeParse(error !== null && typeof error === 'object' && 'code' in error ? error.code : undefined);
    if (refusal.success) throw new TodoSessionLinkErrorV1(refusal.data, error);
    throw new TodoSessionLinkErrorV1('task_link_failed', error);
  }
}
export function projectTodoSessionLinkFailureV1(error: unknown): TodoSessionLinkOutputV1 {
  if (error instanceof TodoSessionLinkErrorV1 && error.code !== 'task_link_failed') return { status: 'refused', reason: error.code };
  // A failed write can have been accepted; the same intent is safe to retry.
  return { status: 'unknown', reason: 'task_link_failed' };
}
