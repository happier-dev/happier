import { sessionAllowedReceipt } from './executor/sessionAllowedOutcome.js';
import { createAnswerReadSchema, exactAnswerPart } from '../json/storedReadSchema.js';
import { INTERNAL_TASK_ACTION_IDS } from './internalTaskActionIdsV1.js';
export { INTERNAL_TASK_ACTION_IDS } from './internalTaskActionIdsV1.js';
import { lazyActionSpecArray } from './lazyActionSpecValue.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { readRecord } from '../inputs/inputRecords.js';
import { InternalTaskGraphPreviewV1ProtocolSchema, TodoAskChangeV1Schema, TodoBeforeTakeV1ProtocolSchema, TodoClaimAttemptBindingV1ProtocolSchema, TodoClaimMutationV1ProtocolSchema, TodoCreateInputV1Schema, TodoItemPatchV1Schema, TodoItemV1Schema, TodoTrackerCopyAttemptV1Schema,
  TodoOutsideTakeClaimV1ProtocolSchema, TodoOutsideTakeSelectionV1ProtocolSchema, TodoOutsideTakeRefusalV1ProtocolSchema,
  TodoReadinessReasonV1ProtocolSchema, TodoReadinessV1ProtocolSchema, TodoStateV1Schema } from '../todos/todoSessionLinkV1.js';
import type { PreNormalizedActionSpec } from './actionSpecs.js';
import { ResourceAccessLevelV1Schema, ResourceCallerAccessV1Schema } from '../teams/resourceGrantAccessV1.js';
import { PrincipalRefV1Schema } from '../teams/principal.js';
import { TASK_EXACT_READ_CONTENT_WITHHELD_REASON_V1, TaskResourceUnavailableV1Schema, TaskResourceV1Schema, TaskAccessGrantMutationResponseV1Schema, TaskAccessGrantRowV1Schema, TaskResourceAddressV1Schema, TaskResourceSelectionV1Schema } from '../todos/taskResourceV1.js';
import { isInternalTaskReferenceV1, TaskLifecycleFactsV1Schema, TriageEntryRefV1Schema, type TriageEntryRefV1 } from '../tasks/entryRefV1.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { TodoLabelColorV1Schema, TodoLabelColorTokenV1Schema } from '../todos/todoLabelColoursV1.js';
import { PlanOutputMilestonesV1Schema, PlanOutputTasksV1Schema, PlanStepAgentV1Schema, validPlanMilestoneReferences } from '../messages/structured/planOutputV1.js';
import { BackendTargetRefV2Schema } from '../backends/targets/backendTargetRefV2.js';
import { SessionIdSchema } from '../sessions/idsV1.js';
import { SessionWorkStateIdentifierV1Schema } from '../sessions/work/state/sessionWorkStateV1.js';
import {
  InternalTaskBaseUnavailableV1Schema, InternalTaskScopeSchema, InternalTaskStartAdmissionV1Schema,
  InternalTaskStartBaseV1Schema, InternalTaskStartChoiceV1Schema,
} from '../todos/todoStartV1.js';

export * from '../todos/taskResourceV1.js';
export {
  InternalTaskBaseUnavailableV1Schema, InternalTaskScopeSchema, InternalTaskStartAdmissionV1Schema,
  InternalTaskStartBaseV1Schema, InternalTaskStartChoiceV1Schema, internalTaskBaseUnavailableV1,
  type InternalTaskBaseUnavailableV1, type InternalTaskStartAdmissionV1, type InternalTaskStartBaseV1, type InternalTaskStartChoiceV1,
} from '../todos/todoStartV1.js';

export const InternalTaskActionIdSchema = lazyZodSchema(() => z.enum(INTERNAL_TASK_ACTION_IDS));
export type InternalTaskActionId = z.infer<typeof InternalTaskActionIdSchema>;
export const InternalTaskSnapshotSchema = lazyZodSchema(() => z.extend(z.omit(TodoItemV1Schema, { settledClaim: true, planOrigin: true, formerWorkers: true, workSaveEndedAttempt: true, workSpendingAllowedAmount: true, changesRequested: true, startedByWorkflowRunId: true }), { state: TodoStateV1Schema,
  lifecycle: z.optional(asProtocolZod(TaskLifecycleFactsV1Schema)),
  version: z.optional(TaskResourceV1Schema.shape.version),
  canChooseSavedLead: z.optional(z.literal(true)),
  startedByRequester: z.optional(z.literal(true)),
  start: z.optional(exactAnswerPart(InternalTaskStartAdmissionV1Schema)),
  savedLeadSessionId: z.optional(asProtocolZod(SessionIdSchema)),
  savedPlanJobTaskId: z.optional(z.string()),
  lastReturned: z.optional(z.strictObject({ by: asProtocolZod(TodoClaimAttemptBindingV1ProtocolSchema),
    version: TaskResourceV1Schema.shape.version, addedAtSave: z.optional(z.literal(true)) })),
  /** A worker had it and left it. Which Sessions that were stays with the Task. */
  hadEarlierWorker: z.optional(z.literal(true)),
  readiness: z.optional(asProtocolZod(TodoReadinessV1ProtocolSchema)),
  ownerAccountId: z.optional(z.string().check(z.minLength(1))), access: z.optional(ResourceCallerAccessV1Schema),
  ownerDisplayName: TaskResourceV1Schema.shape.ownerDisplayName, sharedByName: TaskResourceV1Schema.shape.sharedByName,
  labelColors: z.optional(z.array(TodoLabelColorV1Schema)) }));
const taskAddress = { taskId: z.string().check(z.minLength(1)), ownerAccountId: z.optional(z.string().check(z.minLength(1))) };
const expectedVersion = z.optional(TaskResourceV1Schema.shape.version);
export const InternalTaskListInputSchema = lazyZodSchema(() => z.strictObject({
  selection: z.optional(TaskResourceSelectionV1Schema),
  parent: z.optional(TaskResourceAddressV1Schema),
  descendantsOf: z.optional(z.extend(TaskResourceAddressV1Schema, { includeGroups: z.optional(z.literal(true)), savedPlanParts: z.optional(z.literal(true)) })),
  state: z.optional(TodoStateV1Schema),
  owner: z.optional(z.string().check(z.minLength(1))),
  label: z.optional(z.string().check(z.minLength(1))),
  ready: z.optional(z.boolean()),
  includeAutomationReadiness: z.optional(z.literal(true)),
  includeStartAdmissions: z.optional(z.literal(true)),
  admitStarts: z.optional(z.array(z.union([z.strictObject(taskAddress), asProtocolZod(TriageEntryRefV1Schema)]))),
}));
export const InternalTaskLabelClearColorInputSchema = lazyZodSchema(() => z.strictObject({
  scope: InternalTaskScopeSchema, name: z.string().check(z.minLength(1)),
}));
export const InternalTaskLabelSetColorInputSchema = lazyZodSchema(() => z.extend(InternalTaskLabelClearColorInputSchema, {
  colorToken: TodoLabelColorTokenV1Schema,
}));
const taskParent = z.union([z.string().check(z.minLength(1)), asProtocolZod(TriageEntryRefV1Schema)]);
const singleTaskCreate = lazyZodSchema(() => z.strictObject({
  fields: z.extend(z.omit(TodoCreateInputV1Schema, { id: true }), { parentId: z.optional(taskParent) }),
  claim: z.optional(asProtocolZod(TodoOutsideTakeClaimV1ProtocolSchema)),
  sessionStep: z.optional(z.strictObject({
    sessionId: asProtocolZod(SessionIdSchema),
    sameTitleBefore: z.optional(z.int().check(z.positive())),
    stepId: z.optional(SessionWorkStateIdentifierV1Schema),
  })),
  useTask: z.optional(TaskResourceAddressV1Schema),
}).check(z.refine(({ fields, claim, sessionStep, useTask }) => claim === undefined
  ? fields.about === undefined ? useTask === undefined : sessionStep === undefined && fields.parentId !== undefined && fields.group !== true
  : sessionStep === undefined && useTask === undefined && fields.about !== undefined && fields.parentId === undefined)));
const planTaskWork = lazyZodSchema(() => z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('working'), attempt: asProtocolZod(TodoClaimAttemptBindingV1ProtocolSchema) }),
  z.strictObject({ state: z.literal('returned'), attempt: asProtocolZod(TodoClaimAttemptBindingV1ProtocolSchema),
    report: TodoItemV1Schema.shape.report, branch: TodoItemV1Schema.shape.branch, results: TodoItemV1Schema.shape.results }),
]));
const planTasksToSave = lazyZodSchema(() => {
  const { element, checks } = PlanOutputTasksV1Schema.def;
  const tasks = z.array(z.extend(element, {
    work: z.optional(planTaskWork),
    botId: z.optional(asProtocolZod(SessionIdSchema)),
    endedAttempt: z.optional(asProtocolZod(TodoClaimAttemptBindingV1ProtocolSchema)),
    representedBy: z.optional(TaskResourceAddressV1Schema),
    about: TodoItemV1Schema.shape.about,
  }));
  return z.core.clone(tasks, { ...tasks.def, checks });
});
export const InternalTaskPlanCreateInputSchema = lazyZodSchema(() => z.strictObject({ plan: z.strictObject({
  source: z.strictObject({ kind: z.enum(['plan_run', 'native_exit_plan', 'session_plan_offer', 'session_work']), id: z.string().check(z.minLength(1)) }),
  sessionId: z.string().check(z.minLength(1)),
  tasks: planTasksToSave,
  useTasks: z.optional(z.record(taskAddress.taskId, TaskResourceAddressV1Schema)),
  milestones: z.optional(PlanOutputMilestonesV1Schema),
  compare: z.optional(z.literal(true)),
  revision: z.optional(z.strictObject({ review: z.string().check(z.minLength(1)), remove: z.array(taskAddress.taskId) })),
  /** A standalone Task to keep as the first part of the new job. */
  joins: z.optional(taskAddress.taskId),
  /** The person named by the plan for the top-level job. */
  owner: TodoItemV1Schema.shape.owner,
  /** Names the job that contains the Tasks. */
  title: z.optional(z.string().check(z.minLength(1))),
  /** Saves these Tasks once more beside a job that changed or was deleted. */
  copy: z.optional(z.literal(true)),
  /** A request to create issues for the job and its parts through a tracker connection. */
  trackerCopy: z.optional(z.literal(true)),
}).check(z.refine(plan => validPlanMilestoneReferences(plan) && !(plan.copy && plan.revision)
  && !(plan.trackerCopy && plan.compare)
  && plan.tasks.every(task => (task.endedAttempt === undefined || (plan.source.kind === 'session_work' && task.work === undefined))
    && (plan.source.kind === 'session_work'
      || (task.representedBy === undefined && (task.about === undefined || !isInternalTaskReferenceV1(task.about))))))) }));
const workflowPlanTasks = lazyZodSchema(() => {
  const { element, checks } = PlanOutputTasksV1Schema.def;
  const agentKind = z.strictObject({
    kind: BackendTargetRefV2Schema.shape.kind,
    backendId: BackendTargetRefV2Schema.shape.backendId,
  }).check(z.refine(value => BackendTargetRefV2Schema.safeParse(value).success));
  const tasks = z.array(z.extend(z.pick(element, { id: true, title: true, blockedBy: true, howTested: true }), {
    agent: z.optional(agentKind),
  }));
  return z.core.clone(tasks, { ...tasks.def, checks }).check(z.minLength(1));
});
export const InternalTaskWorkflowPlanCreateInputSchema = lazyZodSchema(() => z.strictObject({ plan: z.strictObject({
  kind: z.literal('workflow'),
  title: z.optional(z.string().check(z.minLength(1))),
  tasks: workflowPlanTasks,
}) }));
export const InternalTaskCreateInputSchema = lazyZodSchema(() => z.union([
  singleTaskCreate, InternalTaskPlanCreateInputSchema, InternalTaskWorkflowPlanCreateInputSchema,
]));
export const InternalTaskEditInputSchema = lazyZodSchema(() => z.union([z.strictObject({ scope: z.optional(InternalTaskScopeSchema), ...taskAddress,
  expectedVersion, ask: z.optional(TodoAskChangeV1Schema), fields: z.optional(z.extend(TodoItemPatchV1Schema, {
    parentId: z.optional(z.nullable(taskParent)),
    hold: z.optional(z.nullable(z.strictObject({ reason: z.optional(z.string()) }))),
  })) }).check(
    z.refine(({ fields, ask }) => fields !== undefined || ask !== undefined),
    z.refine(({ fields, expectedVersion }) => fields?.planAgent === undefined || expectedVersion !== undefined),
  ), z.strictObject({ scope: z.optional(InternalTaskScopeSchema), ...taskAddress,
  expectedVersion: TaskResourceV1Schema.shape.version,
  expectedLeadSessionId: z.nullable(asProtocolZod(SessionIdSchema)),
  fields: z.strictObject({ assignee: z.strictObject({ kind: z.literal('session'), sessionId: asProtocolZod(SessionIdSchema) }) }),
}), z.strictObject({
  scope: z.optional(InternalTaskScopeSchema), ...taskAddress, expectedVersion: TaskResourceV1Schema.shape.version,
  fields: z.optional(z.never()),
  trackerCopy: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('begin'), attempt: z.omit(TodoTrackerCopyAttemptV1Schema, { refused: true, addressUnavailable: true }),
      replacesAttemptId: z.optional(TodoTrackerCopyAttemptV1Schema.shape.id),
    }),
    z.strictObject({ kind: z.literal('refused'), id: TodoTrackerCopyAttemptV1Schema.shape.id,
      addressUnavailable: TodoTrackerCopyAttemptV1Schema.shape.addressUnavailable }),
    z.strictObject({ kind: z.literal('bind'), id: TodoTrackerCopyAttemptV1Schema.shape.id, entryRef: asProtocolZod(TriageEntryRefV1Schema) }),
  ]),
})]));
export const InternalTaskTransitionInputSchema = lazyZodSchema(() => z.strictObject({ scope: z.optional(InternalTaskScopeSchema), ...taskAddress,
  expectedVersion, start: z.optional(z.strictObject({ base: z.optional(InternalTaskStartChoiceV1Schema) })),
  state: z.optional(TodoStateV1Schema), claim: z.optional(asProtocolZod(TodoClaimMutationV1ProtocolSchema)),
  requestChanges: z.optional(z.literal(true)) }).check(
    z.refine(({ state, claim, expectedVersion, requestChanges }) =>
      requestChanges === undefined || (state === 'unstarted' && claim === undefined && expectedVersion !== undefined)),
    z.refine(({ state, claim, start }) => start !== undefined ? claim?.kind === 'take' && state === 'started'
      : claim?.kind === 'accept' ? state === undefined || state === 'completed'
      : state !== undefined || claim?.kind === 'merge' || claim?.kind === 'deployment'),
  ));
const taskGraphPreviewInput = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('delete') }),
  z.strictObject({ kind: z.literal('move'), parentId: z.nullable(taskAddress.taskId) }),
]);
export const InternalTaskGraphPreviewV1Schema = lazyZodSchema(() => asProtocolZod(InternalTaskGraphPreviewV1ProtocolSchema));
export type InternalTaskGraphPreviewV1 = z.infer<typeof InternalTaskGraphPreviewV1Schema>;

export const InternalTaskDeleteInputSchema = lazyZodSchema(() => z.strictObject({
  scope: z.optional(InternalTaskScopeSchema), ...taskAddress, expectedVersion, expected: z.optional(InternalTaskGraphPreviewV1Schema),
}));
export const InternalTaskReadInputSchema = lazyZodSchema(() => z.strictObject({
  ...taskAddress, preview: z.optional(taskGraphPreviewInput), sharePreview: z.optional(z.literal(true)),
  start: z.optional(z.strictObject({ base: z.optional(InternalTaskStartChoiceV1Schema), expectedVersion,
    replaceAttempt: z.optional(asProtocolZod(TodoClaimAttemptBindingV1ProtocolSchema)),
    requestChanges: z.optional(z.literal(true)) })),
}).check(z.refine(({ start, preview, sharePreview }) => start === undefined || (preview === undefined && sharePreview === undefined))));
/** The exact read of one Task, or the look-up of a saved plan by the plan itself. */
export const InternalTaskReadActionInputSchema = lazyZodSchema(() => z.union([InternalTaskReadInputSchema, InternalTaskPlanCreateInputSchema]));
export const InternalTaskShareInputSchema = lazyZodSchema(() => z.strictObject({ scope: InternalTaskScopeSchema, ...taskAddress,
  principal: PrincipalRefV1Schema, accessLevel: ResourceAccessLevelV1Schema }));
export const InternalTaskUnshareInputSchema = lazyZodSchema(() => z.strictObject({
  scope: InternalTaskScopeSchema, ...taskAddress, principal: PrincipalRefV1Schema,
  /** Leaves the person's access to pieces they are responsible for or asked about; the answer lists them in keptPieceIds. */
  preserveResponsibleOrAskedPieces: z.optional(z.literal(true)),
}));
export const InternalTaskGrantsInputSchema = lazyZodSchema(() => z.strictObject(taskAddress));
export const InternalTaskPrepareInputSchema = lazyZodSchema(() => z.strictObject({ scope: InternalTaskScopeSchema, ...taskAddress }));
const unavailable = z.strictObject({ status: z.literal('unavailable') });
const failed = z.strictObject({ status: z.literal('failed'), reason: z.string() });
const refused = z.strictObject({ status: z.literal('refused'), reason: z.string() });
const startRefused = lazyZodSchema(() => z.extend(refused, {
  baseUnavailable: z.optional(InternalTaskBaseUnavailableV1Schema),
  blockerTitles: z.optional(z.array(z.string())),
}));
export const InternalTaskListOutputSchema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('ok'), scope: InternalTaskScopeSchema, todos: z.array(InternalTaskSnapshotSchema), undoneOrder: z.array(z.string()), completedOrder: z.array(z.string()),
    descendantsOf: z.optional(z.extend(TaskResourceAddressV1Schema, { complete: z.boolean(), claimedByOfferRecipient: z.optional(z.literal(true)), savedPlan: z.optional(z.literal(true)) })),
    unavailableTasks: z.optional(z.array(TaskResourceUnavailableV1Schema)), labelCatalog: z.optional(z.array(TodoLabelColorV1Schema)),
    unknownSpendingLimits: z.optional(z.array(TaskResourceAddressV1Schema)),
    manualStartOnlyTasks: z.optional(z.array(TaskResourceAddressV1Schema)),
    notReadyTasks: z.optional(z.array(z.extend(TaskResourceAddressV1Schema, { reason: asProtocolZod(TodoReadinessReasonV1ProtocolSchema) }))) }),
  unavailable, failed, refused,
]));
export const InternalTaskListOutputAnswerSchema: typeof InternalTaskListOutputSchema =
  createAnswerReadSchema(InternalTaskListOutputSchema);
const taskMutationApplied = lazyZodSchema(() => z.strictObject({
  status: z.literal('applied'), scope: InternalTaskScopeSchema, todo: InternalTaskSnapshotSchema,
  createdByRequest: z.optional(z.literal(true)),
  changed: z.optional(TaskAccessGrantMutationResponseV1Schema.shape.changed),
}));
const taskMutationFailures = [unavailable, failed, refused, z.strictObject({ status: z.literal('uncertain'), reason: z.string() })] as const;
export const InternalTaskMutationOutputSchema = lazyZodSchema(() => z.discriminatedUnion('status', [
  taskMutationApplied, ...taskMutationFailures,
]));
const internalTaskEditOutputSchema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.extend(taskMutationApplied, { clearedHold: TodoItemV1Schema.shape.hold }), ...taskMutationFailures,
]));
const takeReply = () => ({
  claimOwnedByCall: z.optional(z.literal(true)),
  beforeTake: z.optional(asProtocolZod(TodoBeforeTakeV1ProtocolSchema)),
});
export const INTERNAL_TASK_UNAPPLIED_FIELDS_V1 = ['howTested', 'owner', 'dueAt', 'labels'] as const;
const internalTaskTakeMutationOutputSchema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.extend(taskMutationApplied, {
    ...takeReply(), unappliedNotes: z.optional(z.string()),
    unappliedFields: z.optional(z.array(z.enum(INTERNAL_TASK_UNAPPLIED_FIELDS_V1))),
  }), ...taskMutationFailures,
]));
// A failed proposal doesn't change or downgrade the Task write.
export const InternalTaskTransitionOutputSchema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.extend(taskMutationApplied, {
    ...takeReply(),
    taskStartBase: z.optional(InternalTaskStartBaseV1Schema),
    unknownSpendingLimits: z.optional(z.array(TaskResourceAddressV1Schema)),
    discussionDraftFailure: z.optional(z.strictObject({ errorCode: z.string(), error: z.string() })),
  }), unavailable, failed, startRefused, taskMutationFailures[3],
]));
export const InternalTaskTransitionOutputAnswerSchema: typeof InternalTaskTransitionOutputSchema =
  createAnswerReadSchema(InternalTaskTransitionOutputSchema);
export const InternalTaskPlanCreateAppliedSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  status: z.literal('plan_applied'), scope: InternalTaskScopeSchema,
  /** The job that holds the Tasks; a single proposed Task has none. */
  jobTaskId: z.optional(taskAddress.taskId),
  phases: z.optional(z.array(z.strictObject({ milestoneId: z.optional(taskAddress.taskId), taskId: taskAddress.taskId }))),
  alreadySaved: z.optional(z.array(taskAddress.taskId).check(z.minLength(1))),
  /** Only Tasks whose plan text was current when this save was confirmed. */
  trackerCopyTasks: z.optional(z.array(z.strictObject({
    taskId: taskAddress.taskId, title: TodoItemV1Schema.shape.title, notes: TodoItemV1Schema.shape.notes,
  }))),
  tasks: z.array(z.strictObject({
    planTaskId: z.string().check(z.minLength(1)), taskId: taskAddress.taskId,
    agent: z.optional(PlanStepAgentV1Schema), botId: z.optional(asProtocolZod(SessionIdSchema)),
  })),
})));
export const InternalTaskPlanComparisonSchema = lazyZodSchema(() => z.strictObject({
  review: z.string(),
  added: z.array(taskAddress.taskId),
  addedPhases: z.array(z.number().check(z.int(), z.nonnegative())),
  removable: z.array(taskAddress.taskId),
  unchanged: z.array(taskAddress.taskId),
  dependenciesChanged: z.array(taskAddress.taskId),
  detailsChanged: z.optional(z.array(taskAddress.taskId)),
  moved: z.array(taskAddress.taskId),
  underWay: z.array(taskAddress.taskId),
}));
/** The saved job came from other work than this plan now proposes. */
export const InternalTaskPlanChangedSchema = lazyZodSchema(() => z.strictObject({
  status: z.literal('refused'), reason: z.literal('task_plan_changed'), jobTaskId: taskAddress.taskId,
  comparison: z.optional(InternalTaskPlanComparisonSchema),
}));
export const InternalTaskCreateOutputSchema = lazyZodSchema(() => z.union([
  internalTaskTakeMutationOutputSchema, InternalTaskPlanCreateAppliedSchema, InternalTaskPlanChangedSchema,
  z.strictObject({ status: z.literal('refused'), reason: z.literal('task_has_discussion'), taskId: taskAddress.taskId }),
  z.strictObject({ status: z.literal('refused'), reason: z.literal('task_plan_reference_missing'),
    taskId: taskAddress.taskId, referencedTaskId: taskAddress.taskId }),
  asProtocolZod(TodoOutsideTakeSelectionV1ProtocolSchema), asProtocolZod(TodoOutsideTakeRefusalV1ProtocolSchema),
]));
/** Reuses the Task list owner to admit a present person's complete selection before any Start. */
export async function admitSelectedTaskStartsV1(
  execute: (actionId: 'tasks.internal.list', input: { admitStarts: readonly (Readonly<{ taskId: string; ownerAccountId?: string }> | TriageEntryRefV1)[] }) => Promise<unknown>,
  targets: readonly (Readonly<{ taskId: string; ownerAccountId?: string }> | TriageEntryRefV1)[],
) {
  return InternalTaskListOutputAnswerSchema.parse(await execute('tasks.internal.list', { admitStarts: targets }));
}

export type InternalTaskListOutput = z.infer<typeof InternalTaskListOutputSchema>;
export type InternalTaskMutationOutput = z.infer<typeof InternalTaskMutationOutputSchema>;
export type InternalTaskScope = z.infer<typeof InternalTaskScopeSchema>;
export const InternalTaskReadOutputSchema = lazyZodSchema(() => z.union([z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('applied'), scope: InternalTaskScopeSchema, todo: InternalTaskSnapshotSchema,
    preview: z.optional(InternalTaskGraphPreviewV1Schema), returnedAtMs: z.optional(z.number()),
    startedByWorkflowRunId: TodoItemV1Schema.shape.startedByWorkflowRunId,
    sharePreviewGroup: z.optional(z.enum(['job', 'phase'])), start: z.optional(InternalTaskStartAdmissionV1Schema) }),
  z.strictObject({ status: z.literal('present_content_withheld'), address: TaskResourceAddressV1Schema,
    reason: z.literal(TASK_EXACT_READ_CONTENT_WITHHELD_REASON_V1) }),
  unavailable, failed, z.extend(startRefused, {
    currentTask: z.optional(z.strictObject({ version: TaskResourceV1Schema.shape.version, title: TodoItemV1Schema.shape.title })),
  }),
]), InternalTaskPlanCreateAppliedSchema, InternalTaskPlanChangedSchema, asProtocolZod(TodoOutsideTakeSelectionV1ProtocolSchema)]));
export const InternalTaskAccessOutputSchema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('access'), ownerAccountId: z.string(), taskId: z.string(), access: z.nullable(ResourceCallerAccessV1Schema),
    grants: z.array(TaskAccessGrantRowV1Schema), ownerDisplayName: TaskResourceV1Schema.shape.ownerDisplayName,
    changed: z.optional(TaskAccessGrantMutationResponseV1Schema.shape.changed),
    pieceRemoval: z.optional(z.strictObject({
      remaining: z.int().check(z.nonnegative()), unchecked: z.int().check(z.nonnegative()),
      inventoryUnavailable: z.optional(z.literal(true)),
    })),
    /** Pieces left alone on purpose, because the person is responsible for them or asked about them. */
    keptPieceIds: z.optional(z.array(z.string())) }),
  unavailable, failed, refused, z.strictObject({ status: z.literal('uncertain'), reason: z.string() }),
]));
export const InternalTaskPrepareOutputSchema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('prepared'), appliedRecipientAccountIds: z.array(z.string()), skippedRecipientAccountIds: z.array(z.string()) }),
  unavailable, failed, refused, z.strictObject({ status: z.literal('uncertain'), reason: z.string() }),
]));
export type InternalTaskReadOutput = z.infer<typeof InternalTaskReadOutputSchema>;
export type InternalTaskAccessOutput = z.infer<typeof InternalTaskAccessOutputSchema>;
export type InternalTaskPrepareOutput = z.infer<typeof InternalTaskPrepareOutputSchema>;
export const InternalTaskDeleteOutputSchema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('deleted'), scope: InternalTaskScopeSchema, taskId: z.string().check(z.minLength(1)) }),
  unavailable, failed, refused, z.strictObject({ status: z.literal('uncertain'), reason: z.string() }),
]));
export const InternalTaskLabelColorOutputSchema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('applied'), scope: InternalTaskScopeSchema, labelCatalog: z.array(TodoLabelColorV1Schema) }),
  unavailable, failed, refused, z.strictObject({ status: z.literal('uncertain'), reason: z.string() }),
]));
export type InternalTaskActionOutput = z.infer<typeof internalTaskEditOutputSchema> | InternalTaskListOutput | z.infer<typeof InternalTaskCreateOutputSchema> | InternalTaskReadOutput | InternalTaskAccessOutput | InternalTaskPrepareOutput
  | z.infer<typeof InternalTaskDeleteOutputSchema>
  | z.infer<typeof InternalTaskLabelColorOutputSchema>;
// An address repeats its caller's `scope`; one that names another Account or Home is refused, so a review keeps it in Technical details.
const shared = { safety: 'safe', requiredAuthority: 'account_automation', executionPlacement: 'account', placements: [],
  originalExecution: { accountRoot: 'allowed' },
  surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false } } as const;
function projectInternalTaskMutation(
  receipt: Readonly<{ status: string }>,
  confirmedOutcome: 'done' | 'partly' | undefined,
): 'done' | 'partly' | 'unknown' | undefined {
  return receipt.status === 'uncertain' ? 'unknown' : confirmedOutcome;
}

function createInternalTaskActionSpecs() {
  return [
  { ...shared, id: 'tasks.internal.labels.setColor', title: 'Set personal task label colour', description: 'Choose a theme colour for this Account’s task label without changing task records.',
    inputHints: { description: 'Choose the colour for a task label in your Account without editing the tasks.', fields: [], },
    sideEffectClass: 'write', changesAccount: true, approval: { result: 'required' }, inputSchema: InternalTaskLabelSetColorInputSchema, outputSchema: InternalTaskLabelColorOutputSchema,
    bindings: { mcpToolName: 'tasks_internal_labels_set_color' }, cli: { acceptsServerId: true, commands: [{ path: ['tasks', 'internal', 'labels', 'set-color'], visibility: 'canonical' }] } },
  { ...shared, id: 'tasks.internal.labels.clearColor', title: 'Clear personal task label colour', description: 'Return this Account’s task label to the neutral theme colour.',
    inputHints: { description: 'Return the selected task label to your theme’s neutral colour.', fields: [], },
    sideEffectClass: 'write', changesAccount: true, approval: { result: 'required' }, inputSchema: InternalTaskLabelClearColorInputSchema, outputSchema: InternalTaskLabelColorOutputSchema,
    bindings: { mcpToolName: 'tasks_internal_labels_clear_color' }, cli: { acceptsServerId: true, commands: [{ path: ['tasks', 'internal', 'labels', 'clear-color'], visibility: 'canonical' }] } },
  { ...shared, id: 'tasks.internal.read', title: 'Read Happier task', description: 'Read one owner-qualified task through its resource authority, or find the tasks already saved from a structured plan.',
    inputHints: { description: 'Open the saved details of a task you can access, or check whether a plan was saved.', fields: [{ path: 'taskId', title: 'Task id', widget: 'text', required: true }], },
    sideEffectClass: 'read', approval: { result: 'none' }, inputSchema: InternalTaskReadActionInputSchema, outputSchema: InternalTaskReadOutputSchema,
    bindings: { mcpToolName: 'tasks_internal_read' }, cli: { acceptsServerId: true, commands: [{ path: ['tasks', 'internal', 'read'], visibility: 'canonical' }] } },
  { ...shared, id: 'tasks.internal.share', title: 'Share Task', description: 'Grant explicit task access, including notes, links and stored linked Session titles. Sharing grants no access to the linked resources.',
    inputHints: { description: 'Share the task’s notes, links and saved Session titles. Access to linked resources stays separate.', fields: [], },
    approvalPolicy: { agentDefault: 'authority', uiConfirmation: 'direct' },
    sideEffectClass: 'write', changesAccount: true, approval: { result: 'required' }, approvalPresentation: { technicalInputPaths: ['scope'] },
    inputSchema: InternalTaskShareInputSchema, outputSchema: InternalTaskMutationOutputSchema,
    sessionAllowedOutcome: sessionAllowedReceipt(InternalTaskMutationOutputSchema, receipt =>
      projectInternalTaskMutation(receipt, receipt.status === 'applied' && receipt.changed ? 'done' : undefined)),
    bindings: { mcpToolName: 'tasks_internal_share' }, cli: { acceptsServerId: true, commands: [{ path: ['tasks', 'internal', 'share'], visibility: 'canonical' }] } },
  { ...shared, id: 'tasks.internal.unshare', title: 'Revoke Happier task access', description: 'Remove an explicit task grant; withdrawal takes effect at the next request.',
    inputHints: { description: 'Remove a person’s direct access to the task from their next request.', fields: [], },
    sideEffectClass: 'write', changesAccount: true, approval: { result: 'required' }, approvalPresentation: { technicalInputPaths: ['scope'] },
    inputSchema: InternalTaskUnshareInputSchema, outputSchema: InternalTaskAccessOutputSchema,
    sessionAllowedOutcome: sessionAllowedReceipt(InternalTaskAccessOutputSchema, receipt => {
      const confirmedOutcome = receipt.status === 'access' && receipt.changed
        ? (receipt.pieceRemoval ? 'partly' : 'done')
        : undefined;
      return projectInternalTaskMutation(receipt, confirmedOutcome);
    }),
    bindings: { mcpToolName: 'tasks_internal_unshare' }, cli: { acceptsServerId: true, commands: [{ path: ['tasks', 'internal', 'unshare'], visibility: 'canonical' }] } },
  { ...shared, id: 'tasks.internal.grants', title: 'Read Happier task access', description: 'Read the admitted task grant roster.',
    inputHints: { description: 'See who the selected task is shared with and what access they have.', fields: [], },
    sideEffectClass: 'read', approval: { result: 'none' }, inputSchema: InternalTaskGrantsInputSchema, outputSchema: InternalTaskAccessOutputSchema,
    bindings: { mcpToolName: 'tasks_internal_grants' }, cli: { acceptsServerId: true, commands: [{ path: ['tasks', 'internal', 'grants'], visibility: 'canonical' }] } },
  { ...shared, id: 'tasks.internal.prepare', title: 'Prepare Happier task recipient keys', description: 'Prepare encrypted task keys for currently admitted recipients through verified Account bindings.',
    inputHints: { description: 'Prepare encrypted access keys for the people who can receive this task.', fields: [], },
    sideEffectClass: 'write', changesAccount: true, approval: { result: 'required' }, approvalPresentation: { technicalInputPaths: ['scope'] },
    inputSchema: InternalTaskPrepareInputSchema, outputSchema: InternalTaskPrepareOutputSchema,
    bindings: { mcpToolName: 'tasks_internal_prepare' }, cli: { acceptsServerId: true, commands: [{ path: ['tasks', 'internal', 'prepare'], visibility: 'canonical' }] } },
  { ...shared, id: 'tasks.internal.list', title: 'List Happier tasks', description: 'Read personal and explicitly shared task records, with private personal ordering.',
    sideEffectClass: 'read', approval: { result: 'none' }, inputSchema: InternalTaskListInputSchema, outputSchema: InternalTaskListOutputSchema,
    inputHints: { description: 'See your own and shared tasks in your private task order.', fields: [
      { path: 'state', title: 'State', widget: 'text' },
      { path: 'owner', title: 'Assignee', widget: 'text' },
      { path: 'label', title: 'Label', widget: 'text' },
      { path: 'ready', title: 'Ready', widget: 'boolean' },
    ] },
    bindings: { mcpToolName: 'tasks_internal_list' }, cli: { acceptsServerId: true, commands: [{ path: ['tasks', 'internal', 'list'], visibility: 'canonical' }] } },
  { ...shared, id: 'tasks.internal.create', title: 'Create personal Happier task', description: 'Create a task or adopt a structured plan’s task graph in the authenticated Account. Use howTested on a Task only where it helps, for one concrete action or observation that shows the Task works.' +
    ' After plan acceptance and before starting a phase, ask the person for every program or key it needs.' +
    ' For each key, first declare its name in their private Project setup (projects.setup.set with intent.kind set to addVariableNames) so the key reaches the work, including new checkouts, without a commit.' +
    ' Ask with session_needs_you_raise from a Session in the Project where the work will run. Name the Task or phase in task and the key in projectSecret. Never ask for a key’s value in chat.',
    sideEffectClass: 'write', changesAccount: true, approval: { result: 'required' }, inputSchema: InternalTaskCreateInputSchema, outputSchema: InternalTaskCreateOutputSchema,
    sessionAllowedOutcome: sessionAllowedReceipt(InternalTaskCreateOutputSchema, receipt =>
      projectInternalTaskMutation(receipt, receipt.status === 'applied' && receipt.createdByRequest ? 'done' : undefined)),
    inputHints: { description: 'Create a personal task or add tasks from a structured plan. Each Task may include one concrete way to see that it works in howTested.', fields: [
      { path: 'fields', title: 'Task fields', widget: 'json' },
      { path: 'plan', title: 'Plan', widget: 'json' },
    ] },
    bindings: { mcpToolName: 'tasks_internal_create' }, cli: { acceptsServerId: true, commands: [{ path: ['tasks', 'internal', 'create'], visibility: 'canonical' }] } },
  { ...shared, id: 'tasks.internal.edit', title: 'Edit Happier task', description: 'Apply supported fields to the addressed task, preserving concurrent fields and Session links.',
    sideEffectClass: 'write', changesAccount: true, approval: { result: 'required' }, inputSchema: InternalTaskEditInputSchema, outputSchema: internalTaskEditOutputSchema,
    sessionAllowedOutcome: sessionAllowedReceipt(internalTaskEditOutputSchema, receipt =>
      projectInternalTaskMutation(receipt, receipt.status === 'applied' ? 'done' : undefined)),
    approvalPolicy: { agentDefaultForInput: input => {
      const fields = readRecord(readRecord(input).fields);
      return fields.hold === null || fields.workSpendingLimit !== undefined;
    } },
    approvalPresentation: { technicalInputPaths: ['scope', 'expectedVersion', 'expectedLeadSessionId'] },
    inputHints: { description: 'Change the task details while keeping its existing Session links.', fields: [
      { path: 'scope', title: 'Task Home and Account', widget: 'json' },
      { path: 'taskId', title: 'Task', widget: 'text', required: true },
      { path: 'expectedVersion', title: 'Task revision', widget: 'number' },
      { path: 'fields', title: 'Fields to change', widget: 'json' },
    ] },
    bindings: { mcpToolName: 'tasks_internal_edit' }, cli: { acceptsServerId: true, commands: [{ path: ['tasks', 'internal', 'edit'], visibility: 'canonical' }] } },
  { ...shared, id: 'tasks.internal.transition', title: 'Change Happier task state', description: 'Apply the task state through its canonical completion and personal ordering owner.',
    sideEffectClass: 'write', changesAccount: true, approval: { result: 'required' }, inputSchema: InternalTaskTransitionInputSchema, outputSchema: InternalTaskTransitionOutputSchema,
    sessionAllowedOutcome: sessionAllowedReceipt(InternalTaskTransitionOutputSchema, (receipt, input) =>
      readRecord(readRecord(input).claim).kind === 'result' ? undefined
        : projectInternalTaskMutation(receipt, receipt.status === 'applied' ? 'done' : undefined)),
    approvalPolicy: { agentDefaultForInput: input => readRecord(readRecord(input).claim).kind === 'accept' },
    approvalPresentation: { technicalInputPaths: ['scope', 'expectedVersion'] },
    inputHints: { description: 'Change the task’s completion state and update its place in your personal task order.', fields: [
      { path: 'scope', title: 'Task Home and Account', widget: 'json' },
      { path: 'taskId', title: 'Task', widget: 'text', required: true },
      { path: 'expectedVersion', title: 'Task revision', widget: 'number' },
      { path: 'state', title: 'State', widget: 'select', required: true, options: [{ value: 'backlog', label: 'Backlog' }, { value: 'unstarted', label: 'Unstarted' }, { value: 'started', label: 'Started' }, { value: 'ready_for_review', label: 'Ready for review' }, { value: 'completed', label: 'Completed' }, { value: 'canceled', label: 'Canceled' }] },
      { path: 'claim', title: 'Claim operation', widget: 'json' },
    ] },
    bindings: { mcpToolName: 'tasks_internal_transition' }, cli: { acceptsServerId: true, commands: [{ path: ['tasks', 'internal', 'transition'], visibility: 'canonical' }] } },
  { ...shared, id: 'tasks.internal.delete', title: 'Delete Happier task', description: 'Delete a task you own and retire its sharing grants.',
    inputHints: { description: 'Delete a task you own and remove its sharing grants.', fields: [], },
    safety: 'danger', sideEffectClass: 'write', changesAccount: true, approval: { result: 'required' }, approvalPresentation: { technicalInputPaths: ['scope'] },
    inputSchema: InternalTaskDeleteInputSchema, outputSchema: InternalTaskDeleteOutputSchema,
    bindings: { mcpToolName: 'tasks_internal_delete' }, cli: { acceptsServerId: true, commands: [{ path: ['tasks', 'internal', 'delete'], visibility: 'canonical' }] } },
] as const satisfies readonly PreNormalizedActionSpec[];
}

export const INTERNAL_TASK_ACTION_SPECS: ReturnType<typeof createInternalTaskActionSpecs> = lazyActionSpecArray(createInternalTaskActionSpecs);
