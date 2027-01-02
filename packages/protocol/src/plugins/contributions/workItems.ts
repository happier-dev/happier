import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { TaskResourceAddressV1Schema } from '../../todos/taskResourceAddressV1.js';
import { TaskResourceVersionV1Schema } from '../../todos/taskResourceV1.js';
import { TodoAcceptanceActorV1ProtocolSchema, TodoTrackerCopyAttemptV1Schema, TodoClaimAttemptBindingV1ProtocolSchema, TodoItemV1Schema, TodoReadinessV1ProtocolSchema, TodoStateV1Schema, WorkerKeptArtifactAddressV1ProtocolSchema } from '../../todos/todoSessionLinkV1.js';
import { PluginNoticePageV1Schema } from '../../activity/accountNoticePageV1.js';
import { PluginClientExecutionPlatformsV1Schema, PluginClientExecutionReferenceV1Schema } from './clientExecution.js';
import { PluginContributionLocalIdSchema } from '../contributionIdentity.js';
import { asProtocolZod, projectZodProtocolSchema } from '../actions/internalProtocolZodAdapter.js';

/** V1 development author contract. All identity, routing and runtime objects are closed. */
export const PLUGIN_WORK_ITEMS_LOCAL_ID_V1 = 'work-items' as const;
const ItemId = lazyZodSchema(() => z.string().check(z.minLength(1)));
export const PluginWorkItemCategoryV1Schema = lazyZodSchema(() => z.enum(['backlog', 'unstarted', 'started', 'completed', 'canceled']));
export type PluginWorkItemCategoryV1 = z.infer<typeof PluginWorkItemCategoryV1Schema>;
export const PluginWorkItemsContributionV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.literal(PLUGIN_WORK_ITEMS_LOCAL_ID_V1),
  client: PluginClientExecutionReferenceV1Schema,
  platforms: PluginClientExecutionPlatformsV1Schema,
  /** Same-plugin named Action; invocation still passes ordinary Action policy. */
  transitionAction: z.optional(asProtocolZod(PluginContributionLocalIdSchema)),
}));
export type PluginWorkItemsContributionV1 = z.infer<typeof PluginWorkItemsContributionV1Schema>;
export const PluginWorkItemV1Schema = lazyZodSchema(() => z.strictObject({
  title: z.string().check(z.minLength(1)),
  category: z.nullable(PluginWorkItemCategoryV1Schema),
  categoryLabel: z.optional(z.string().check(z.minLength(1))),
  parentItemId: z.optional(ItemId),
  parentTitle: z.optional(z.string().check(z.minLength(1))),
  linkedSessions: z.readonly(z.array(z.readonly(z.strictObject({ serverId: ItemId, sessionId: ItemId })))),
  page: z.optional(PluginNoticePageV1Schema),
  /** A qualified outside Session link identified by this Work Item's id. */
  source: z.optional(z.readonly(z.strictObject({
    tracker: ItemId,
    designation: z.optional(ItemId),
    url: z.optional(z.string()),
    unavailable: z.optional(z.literal(true)),
    reason: z.optional(z.enum(['permission', 'transient', 'disconnected', 'unavailable'])),
  }))),
  /** Native Task facts from the same authorized read, available independently of manual Session links. */
  task: z.optional(z.readonly(z.strictObject({
    address: TaskResourceAddressV1Schema,
    /** Qualified outside origin of the independently readable Task. */
    sourceItemId: z.optional(ItemId),
    savedPlanJobTaskId: z.optional(ItemId),
    trackerCopyAttempt: z.optional(TodoTrackerCopyAttemptV1Schema),
    creationIntent: TodoItemV1Schema.shape.creationIntent,
    /** A phase is named only when its Task is readable in this Account. */
    parent: z.optional(z.readonly(z.strictObject({ itemId: ItemId, title: ItemId }))),
    group: z.optional(z.literal(true)),
    blockedBy: z.optional(z.readonly(z.array(TaskResourceAddressV1Schema))),
    steps: z.optional(z.readonly(z.strictObject({
      total: z.number().check(z.int(), z.nonnegative()),
      completed: z.number().check(z.int(), z.nonnegative()),
      children: z.readonly(z.array(TaskResourceAddressV1Schema)),
    }))),
    state: z.optional(TodoStateV1Schema),
    /** The current return time, or the completion time when the Task has no return. */
    finishedAtMs: TodoItemV1Schema.shape.completedAt,
    readiness: z.optional(asProtocolZod(TodoReadinessV1ProtocolSchema)),
    claim: z.optional(asProtocolZod(TodoClaimAttemptBindingV1ProtocolSchema)),
    /** The worker credited in Session Work when there is no active claim. */
    returnedBy: z.optional(asProtocolZod(TodoClaimAttemptBindingV1ProtocolSchema)),
    /** The version these facts were read at: what a change of this Task names. */
    version: z.optional(TaskResourceVersionV1Schema),
    /** The returned edition that waits for a person's Accept. */
    returnToAccept: z.optional(TaskResourceVersionV1Schema),
    /** What the latest return holds, each in its exact saved version, and who accepted that return. */
    returned: z.optional(z.readonly(z.strictObject({
      results: z.readonly(z.array(asProtocolZod(WorkerKeptArtifactAddressV1ProtocolSchema))),
      acceptedBy: z.optional(asProtocolZod(TodoAcceptanceActorV1ProtocolSchema)),
    }))),
    /** A worker returned it or handed it over: the Task gives its own status until somebody takes it. */
    hasEarlierWork: z.optional(z.literal(true)),
    savedJobLeadSessionId: z.optional(ItemId),
    assigneeSessionId: z.optional(ItemId),
    savedTaskHandover: z.optional(z.readonly(z.strictObject({
      leadSessionId: ItemId, expectedVersion: TaskResourceVersionV1Schema,
    }))),
    /** Spending terms, the crossing mark and the current hold belong to the Task's Account. */
    workSpendingLimit: TodoItemV1Schema.shape.workSpendingLimit,
    workSpendingLimitReachedAt: TodoItemV1Schema.shape.workSpendingLimitReachedAt,
    hold: TodoItemV1Schema.shape.hold,
  }))),
  transitions: z.optional(z.readonly(z.array(z.readonly(z.strictObject({ id: ItemId, label: ItemId, category: PluginWorkItemCategoryV1Schema }))))),
}));
export type PluginWorkItemV1 = z.infer<typeof PluginWorkItemV1Schema>;
export const PluginWorkItemsResolveRequestV1Schema = lazyZodSchema(() => z.readonly(z.strictObject({
  serverId: ItemId,
  itemIds: z.readonly(z.array(ItemId)),
  includeNativeTaskFacts: z.optional(z.literal(true)),
})));
export type PluginWorkItemsResolveRequestV1 = z.infer<typeof PluginWorkItemsResolveRequestV1Schema>;
export const PluginWorkItemsResolveResultV1Schema = lazyZodSchema(() => z.record(ItemId, z.nullable(PluginWorkItemV1Schema)));
export type PluginWorkItemsResolveResultV1 = z.infer<typeof PluginWorkItemsResolveResultV1Schema>;
export const PluginWorkItemsFindLinkedRequestV1Schema = lazyZodSchema(() => z.readonly(z.strictObject({
  serverId: ItemId,
  sessionIds: z.readonly(z.array(ItemId)),
  includeNativeTaskFacts: z.optional(z.literal(true)),
})));
export type PluginWorkItemsFindLinkedRequestV1 = z.infer<typeof PluginWorkItemsFindLinkedRequestV1Schema>;
/** Known accessible candidates survive incomplete source coverage; completeness never follows from emptiness. */
export const PluginWorkItemsFindLinkedResultV1Schema = lazyZodSchema(() => z.readonly(z.strictObject({
  itemIds: z.readonly(z.array(ItemId)),
  complete: z.boolean(),
})));
export type PluginWorkItemsFindLinkedResultV1 = z.infer<typeof PluginWorkItemsFindLinkedResultV1Schema>;
export const PluginWorkItemsWatchRequestV1Schema = lazyZodSchema(() => z.readonly(z.strictObject({ serverId: ItemId, itemIds: z.readonly(z.array(ItemId)), sessionIds: z.optional(z.readonly(z.array(ItemId))) })));
export type PluginWorkItemsWatchRequestV1 = z.infer<typeof PluginWorkItemsWatchRequestV1Schema>;
const WorkItemTransitionInput = lazyZodSchema(() => z.strictObject({ serverId: ItemId, itemId: ItemId, transitionId: ItemId }));
export const PluginWorkItemTransitionInputV1Schema = projectZodProtocolSchema(WorkItemTransitionInput);
export type PluginWorkItemTransitionInputV1 = z.infer<typeof WorkItemTransitionInput>;
