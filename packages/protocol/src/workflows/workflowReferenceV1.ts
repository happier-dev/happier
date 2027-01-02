import type { AutomationQualifiedPluginContributionRefV1 } from '../automations/automationEventDeclarationV1.js';
import type { AutomationActionRunEvidenceV1 } from '../automations/automationActionOccurrenceV1.js';
import { AutomationActionPhaseV1Schema } from '../automations/automationActionIdentityV1.js';
import { PluginContributionIdentityV1Schema } from '../plugins/contributionIdentity.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { MENTION_KIND_V1, readMentionRefOpaqueForKindV1 } from '../runtime/input/mentionRefV1.js';
import { SessionNonPathDirectoryIntentV1Schema } from '../sessions/creation/sessionDirectoryIntentV1.js';

import { StrictJsonValueSchema, type JsonValue } from '../json/strictJsonValue.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { workflowMetricAnomalyPolicyShape, workflowPercentChangePolicyShape, workflowThresholdPolicyShape, isWorkflowMetricSevereThresholdStricter } from './workflowMetricAnomalyV1.js';
import type { WorkflowBlock } from './workflowV1.js';
import { WorkflowMetricGranularityV1Schema, type WorkflowMetricGranularityV1 } from './workflowMetricSeriesV1.js';
import { WorkflowBlockIdProtocolSchema } from './workflowBlockIdProtocol.js';
import { createStoredReadSchema, defineStoredReadProjection } from '../json/storedReadSchema.js';
import { CanvasArtifactRefV1Schema } from '../artifacts/artifactCollaborationV1.js';
import { ArtifactRevisionV1Schema } from '../artifacts/artifactRevisionV1.js';

export {
  WorkflowBlockIdProtocolSchema,
  type WorkflowBlockId,
} from './workflowBlockIdProtocol.js';

const WORKFLOW_BLOCK_ID_RULE = 'Workflow block and step IDs must start with a letter (A–Z or a–z). Use short names such as check. The remaining characters can be letters, digits, underscores, or hyphens.';

/** Canonical Zod projection for incumbent workflow schemas. */
export const WorkflowBlockIdSchema = asProtocolZod(WorkflowBlockIdProtocolSchema, WORKFLOW_BLOCK_ID_RULE)
  .register(z.globalRegistry, { description: WORKFLOW_BLOCK_ID_RULE });

/**
 * Typed workflow references, scopes and conditions.
 *
 * These are the authored halves of FLOW §3.1: they name a producer **block**
 * plus the scope in which to resolve it. They never contain a runtime
 * invocation/record id — admission binds an authored reference to the exact
 * parent-owned invocation row, and that binding is private progress content.
 *
 * The daemon interpreter and the editor both import these declarations; there
 * is no second reference dialect.
 */

/** Declared workflow input names use identifier syntax so they can be named in evidence bindings. */
export const WorkflowInputNameSchema = lazyZodSchema(() => z.string().check(z.regex(/^[A-Za-z][A-Za-z0-9_]*$/)));

export const WorkflowResolvedInputsV1Schema = lazyZodSchema(() => z.record(z.string(), StrictJsonValueSchema).check(z.superRefine((inputs, context) => {
  for (const inputName of Object.keys(inputs)) {
    if (!WorkflowInputNameSchema.safeParse(inputName).success) {
      context.addIssue({ code: 'custom', path: [inputName], message: 'Invalid Workflow input name' });
    }
  }
})));
export type WorkflowResolvedInputsV1 = z.infer<typeof WorkflowResolvedInputsV1Schema>;

export type WorkflowReferenceScope =
  | { kind: 'current' }
  | { kind: 'previous_iteration'; loopBlockId: string }
  | { kind: 'outer'; levels: number }
  | { kind: 'item'; loopBlockId: string; index: WorkflowValueReference };

export const WorkflowReferenceScopeSchema: z.ZodMiniType<WorkflowReferenceScope> = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('current') }),
  z.strictObject({ kind: z.literal('previous_iteration'), loopBlockId: WorkflowBlockIdSchema }),
  z.strictObject({ kind: z.literal('outer'), levels: z.number().check(z.int(), z.positive(), z.int()) }),
  z.strictObject({ kind: z.literal('item'), loopBlockId: WorkflowBlockIdSchema, index: z.lazy(() => WorkflowValueReferenceSchema) }),
]));

/** The token's binding address, shared by validation, editing and materialization. */
export function readWorkflowStepInputIndexV1(ref: string): number | null {
  const opaque = readMentionRefOpaqueForKindV1(MENTION_KIND_V1.workflowInput, ref);
  if (opaque === null || !/^\d+$/.test(opaque)) return null;
  const index = Number(opaque);
  return Number.isSafeInteger(index) ? index : null;
}

/** Lexical block lists, rooted at the enclosing Workflow frame. */
export type WorkflowLexicalScope = Readonly<{
  blocks: readonly WorkflowBlock[];
  loop?: Readonly<{
    blockId: string;
    kind: 'count' | 'items' | 'until' | 'evaluate';
    execution?: 'sequential' | 'parallel';
  }>;
}>;

export type WorkflowLexicalScopeSelection =
  | Readonly<{ kind: 'current'; levelIndex: number }>
  | Readonly<{ kind: 'previous_iteration'; levelIndex: number; loopBlockId: string }>
  | Readonly<{ kind: 'item'; levelIndex: number; loop: Extract<WorkflowBlock, { kind: 'loop' }> }>
  | Readonly<{ kind: 'invalid'; code: 'invalid_reference_scope' }>;

/** Choose a lexical list, without loading or deciding availability of its rows. */
export function selectWorkflowLexicalScope(
  levels: readonly WorkflowLexicalScope[],
  scope: WorkflowReferenceScope,
): WorkflowLexicalScopeSelection {
  if (levels.length > 0) {
    if (scope.kind === 'current') return { kind: 'current', levelIndex: levels.length - 1 };
    if (scope.kind === 'outer') {
      const levelIndex = levels.length - 1 - scope.levels;
      if (Number.isSafeInteger(scope.levels) && scope.levels > 0 && levelIndex >= 0) {
        return { kind: 'current', levelIndex };
      }
    } else if (scope.kind === 'item') {
      for (let levelIndex = levels.length - 1; levelIndex >= 0; levelIndex -= 1) {
        const loop = levels[levelIndex]!.blocks.find(block => block.id === scope.loopBlockId);
        if (loop?.kind === 'loop' && loop.repetition.kind === 'items') return { kind: 'item', levelIndex, loop };
      }
    } else {
      for (let levelIndex = levels.length - 1; levelIndex >= 0; levelIndex -= 1) {
        const loop = levels[levelIndex]!.loop;
        if (loop?.blockId !== scope.loopBlockId) continue;
        if (loop.kind === 'items' && loop.execution === 'parallel') break;
        return { kind: 'previous_iteration', levelIndex, loopBlockId: loop.blockId };
      }
    }
  }
  return { kind: 'invalid', code: 'invalid_reference_scope' };
}

/** Select the loop and the first occurrence included in a trailing count. */
export function selectWorkflowLoopTrailingScope(
  levels: readonly WorkflowLexicalScope[],
  scope: WorkflowReferenceScope,
): Readonly<{ levelIndex: number; previous: boolean }> | undefined {
  if (scope.kind === 'previous_iteration') {
    const selected = selectWorkflowLexicalScope(levels, scope);
    if (selected.kind === 'previous_iteration') return { levelIndex: selected.levelIndex, previous: true };
  } else if (scope.kind === 'current') {
    for (let levelIndex = levels.length - 1; levelIndex >= 0; levelIndex -= 1) {
      if (levels[levelIndex]!.loop) return { levelIndex, previous: false };
    }
  }
  return undefined;
}

/**
 * Authored producer reference. This exists before any invocation row does, so
 * it names the authored block plus the scope that selects which occurrence of
 * that block the consumer means.
 */
export const WorkflowAuthoredProducerRefSchema = lazyZodSchema(() => z.strictObject({
  blockId: WorkflowBlockIdSchema,
  scope: z._default(WorkflowReferenceScopeSchema, { kind: 'current' }),
}));
export type WorkflowAuthoredProducerRef = z.infer<typeof WorkflowAuthoredProducerRefSchema>;

export const WorkflowResultPathSchema = lazyZodSchema(() => z._default(z
  .array(z.union([z.string(), z.number().check(z.int(), z.nonnegative(), z.int())])), []));

export const WorkflowAuthoredResultReferenceSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('result'),
  producer: WorkflowAuthoredProducerRefSchema,
  path: WorkflowResultPathSchema,
  optional: z.optional(z.literal(true)),
  // The Step requires this entire result in its rendered prompt.
  preserveInPrompt: z.optional(z.literal(true)),
}));
export type WorkflowAuthoredResultReference = z.infer<typeof WorkflowAuthoredResultReferenceSchema>;

/** An immutable binary Artifact address. The detached Run host opens it with the admitted requester. */
export const WorkflowArtifactImageInputV1Schema = lazyZodSchema(() => z.extend(CanvasArtifactRefV1Schema, {
  revision: ArtifactRevisionV1Schema,
}));
export type WorkflowArtifactImageInputV1 = z.infer<typeof WorkflowArtifactImageInputV1Schema>;

/**
 * Authored projection of one exact producer invocation's persisted workspace.
 * The definition keeps the scoped producer reference; runtime resolves that
 * reference to the private row-local descriptor before materializing input.
 */
export const WorkflowAuthoredWorkspaceReferenceSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('workspace'),
  producer: WorkflowAuthoredProducerRefSchema,
  field: z.enum(['directory', 'checkoutRootPath']),
}));
export type WorkflowAuthoredWorkspaceReference = z.infer<typeof WorkflowAuthoredWorkspaceReferenceSchema>;

const WorkflowAuthoredSessionReferenceSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('session'),
  producer: WorkflowAuthoredProducerRefSchema,
  field: z.optional(z.literal('sessionId')),
  optional: z.optional(z.literal(true)),
}).check(z.superRefine((reference, ctx) => {
  if (reference.optional && reference.field !== 'sessionId') {
    ctx.addIssue({ code: 'custom', path: ['optional'], message: 'Only a local Session id can be optional.' });
  }
})));
type WorkflowAuthoredSessionReference = z.infer<typeof WorkflowAuthoredSessionReferenceSchema>;
const WorkflowSessionContextSourceSchema = lazyZodSchema(() => z.union([
  WorkflowAuthoredResultReferenceSchema,
  z.strictObject({ ...WorkflowAuthoredSessionReferenceSchema.shape, field: z.literal('sessionId') }),
]));
type WorkflowSessionContextSource = z.infer<typeof WorkflowSessionContextSourceSchema>;

/** Count consecutive matching results in the nearest loop's committed history. */
export const WorkflowLoopTrailingCountReferenceSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('loop_trailing_count'),
  producer: WorkflowAuthoredProducerRefSchema,
  path: WorkflowResultPathSchema,
  equals: StrictJsonValueSchema,
}));
export type WorkflowLoopTrailingCountReference = z.infer<typeof WorkflowLoopTrailingCountReferenceSchema>;

export const WORKFLOW_SESSION_ATTENTION_EVENT_V1 = { kind: 'sessionLifecycle', event: 'userActionRequired' } as const;

export type WorkflowTriggerEventIdentityV1 = AutomationQualifiedPluginContributionRefV1
  | typeof WORKFLOW_SESSION_ATTENTION_EVENT_V1
  | Readonly<{ kind: 'action'; phase: AutomationActionRunEvidenceV1['phase'] }>;

export const WorkflowActionTriggerEventIdentityV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('action'), phase: AutomationActionPhaseV1Schema,
}));
export const WorkflowTriggerEventIdentityV1Schema = lazyZodSchema(() => z.union([
  asProtocolZod(PluginContributionIdentityV1Schema), WorkflowActionTriggerEventIdentityV1Schema,
  z.strictObject({
    kind: z.literal(WORKFLOW_SESSION_ATTENTION_EVENT_V1.kind),
    event: z.literal(WORKFLOW_SESSION_ATTENTION_EVENT_V1.event),
  }),
]));

export type WorkflowTriggerEventReferenceV1 = Readonly<{ kind: 'trigger_event'; event: WorkflowTriggerEventIdentityV1; path: (string | number)[] }>;

export const WorkflowTriggerEventReferenceV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('trigger_event'), event: WorkflowTriggerEventIdentityV1Schema,
  path: WorkflowResultPathSchema,
}));

export const WORKFLOW_STEP_FAILURE_FIELDS = ['errorCode', 'cause'] as const;
export type WorkflowStepFailureReferenceV1 = Readonly<{
  kind: 'step_failure';
  field: (typeof WORKFLOW_STEP_FAILURE_FIELDS)[number];
}>;

export type WorkflowValueReference =
  | WorkflowStepFailureReferenceV1
  | WorkflowTriggerEventReferenceV1
  | Readonly<{ kind: 'literal'; value: JsonValue }>
  | Readonly<{ kind: 'input'; name: string; path?: (string | number)[] }>
  | WorkflowAuthoredResultReference
  | WorkflowAuthoredWorkspaceReference
  | WorkflowAuthoredSessionReference
  | WorkflowLoopTrailingCountReference
  | Readonly<{ kind: 'discussion_context'; scope: 'addressing_message' | 'so_far' }>
  | Readonly<{ kind: 'session_context'; recentTurns: number; session?: WorkflowSessionContextSource }>
  | Readonly<{ kind: 'session_context_field'; field: 'usage.tokensUsed' | 'goal.tokenBudget' | 'goal.currentRevision' }>
  | Readonly<{ kind: 'session_context_field'; field: 'goal.revision'; producer: WorkflowAuthoredProducerRef }>
  | Readonly<{ kind: 'item'; field: 'value' | 'index' | 'position' | 'count'; path?: (string | number)[] }>
  | Readonly<{ kind: 'iteration'; field: 'index' | 'position' | 'count' | 'stopReason' }>
  | Readonly<{ kind: 'metric_series_range'; granularity: WorkflowMetricGranularityV1 } & (
    { seasonality?: never; previewDays?: never }
    | { seasonality: 'none' | 'weekday' | 'hour' | 'weekday_hour'; previewDays: 30 }
  )>;

/** Shared path selection for frozen admission facts and invocation-time inputs. */
export function readWorkflowValuePathV1(value: JsonValue, path: readonly (string | number)[]): JsonValue | undefined {
  let selected: JsonValue | undefined = value;
  for (const [index, segment] of path.entries()) {
    if (Array.isArray(selected) && segment === '*') {
      const suffix = path.slice(index + 1);
      const values: JsonValue[] = [];
      for (const item of selected) {
        const value = readWorkflowValuePathV1(item, suffix);
        // Missing members make the projection unresolved instead of changing its scope.
        if (value === undefined) return undefined;
        values.push(value);
      }
      return values;
    }
    selected = Array.isArray(selected)
      ? typeof segment === 'number' ? selected[segment] : segment === 'last' ? selected.at(-1) : undefined
      : selected !== null && typeof selected === 'object' && typeof segment === 'string'
        ? (selected as Readonly<Record<string, JsonValue>>)[segment] : undefined;
    if (selected === undefined) return undefined;
  }
  return selected;
}

export const WorkflowInputReferenceV1Schema = z.strictObject({
  kind: z.literal('input'), name: WorkflowInputNameSchema, path: z.optional(WorkflowResultPathSchema),
});

export const WORKFLOW_SESSION_CONTEXT_FIELD_TYPES_V1 = {
  'usage.tokensUsed': 'number',
  'goal.tokenBudget': 'number',
  'goal.currentRevision': 'string',
  'goal.revision': 'string',
} as const satisfies Readonly<Record<Extract<WorkflowValueReference, { kind: 'session_context_field' }>['field'], 'number' | 'string'>>;

const metricSeriesRangeReferenceShape = {
  kind: z.literal('metric_series_range'), granularity: WorkflowMetricGranularityV1Schema,
};

export const WorkflowValueReferenceSchema: z.ZodMiniType<WorkflowValueReference> = lazyZodSchema(() => (z.union([z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('literal'), value: StrictJsonValueSchema }),
  WorkflowInputReferenceV1Schema,
  WorkflowTriggerEventReferenceV1Schema,
  z.strictObject({ kind: z.literal('step_failure'), field: z.enum(WORKFLOW_STEP_FAILURE_FIELDS) }),
  WorkflowAuthoredResultReferenceSchema,
  WorkflowAuthoredWorkspaceReferenceSchema,
  WorkflowAuthoredSessionReferenceSchema,
  WorkflowLoopTrailingCountReferenceSchema,
  z.strictObject({ kind: z.literal('discussion_context'), scope: z.enum(['addressing_message', 'so_far']) }),
  z.strictObject({ kind: z.literal('session_context'), recentTurns: z.number().check(z.int(), z.nonnegative(), z.int()),
    session: z.optional(WorkflowSessionContextSourceSchema) }),
  z.discriminatedUnion('field', [
    z.strictObject({ kind: z.literal('session_context_field'), field: z.enum(['usage.tokensUsed', 'goal.tokenBudget', 'goal.currentRevision']) }),
    z.strictObject({ kind: z.literal('session_context_field'), field: z.literal('goal.revision'),
      producer: WorkflowAuthoredProducerRefSchema }),
  ]),
  z.strictObject({ kind: z.literal('item'), field: z.enum(['value', 'index', 'position', 'count']),
    path: z.optional(WorkflowResultPathSchema._zod.def.innerType) }).check(z.superRefine((reference, ctx) => {
      if (reference.path !== undefined && reference.field !== 'value') {
        ctx.addIssue({ code: 'custom', path: ['path'], message: 'Only the item value has a field path' });
      }
    })),
  z.strictObject({ kind: z.literal('iteration'), field: z.enum(['index', 'position', 'count', 'stopReason']) }),
  z.strictObject({ ...metricSeriesRangeReferenceShape,
    seasonality: z.enum(['none', 'weekday', 'hour', 'weekday_hour']), previewDays: z.literal(30) }),
]), z.strictObject(metricSeriesRangeReferenceShape)]) as unknown as z.ZodMiniType<WorkflowValueReference>));

export const WORKFLOW_COMPARE_OPERATORS = ['eq', 'neq', 'lt', 'lte', 'gt', 'gte'] as const;
export type WorkflowCompareOperator = (typeof WORKFLOW_COMPARE_OPERATORS)[number];

const workflowMetricConditionShape = {
  series: WorkflowAuthoredResultReferenceSchema,
  cooldownMs: z.number().check(z.int(), z.nonnegative()),
  notifyOnMissingUpdates: z.optional(z.boolean()),
};
const WorkflowMetricAnomalyConditionV1Schema = z.strictObject({
  ...workflowMetricConditionShape,
  ...workflowMetricAnomalyPolicyShape,
  kind: z.literal('anomaly'),
});
export const WorkflowPercentChangeConditionV1Schema = z.strictObject({
  ...workflowMetricConditionShape,
  ...workflowPercentChangePolicyShape,
});

const workflowThresholdConditionShape = { ...workflowMetricConditionShape, ...workflowThresholdPolicyShape };
const WorkflowThresholdConditionV1Schema = z.strictObject(workflowThresholdConditionShape).check(
  z.refine(isWorkflowMetricSevereThresholdStricter, { path: ['severeThreshold'], message: 'The second limit must be stricter' }),
);
const workflowSeriesConditionSchemas = [
  WorkflowMetricAnomalyConditionV1Schema, WorkflowPercentChangeConditionV1Schema, WorkflowThresholdConditionV1Schema,
] as const;
export const WorkflowSeriesConditionV1Schema = z.discriminatedUnion('kind', workflowSeriesConditionSchemas);
export type WorkflowSeriesCondition = Readonly<z.infer<typeof WorkflowSeriesConditionV1Schema>>;

const workflowSeriesConditionKinds = new Set<string>(workflowSeriesConditionSchemas.map(schema => schema.shape.kind._zod.def.values[0]));
export function isWorkflowSeriesCondition(condition: WorkflowCondition | undefined): condition is WorkflowSeriesCondition {
  return condition !== undefined && workflowSeriesConditionKinds.has(condition.kind);
}

export const WorkflowListChangeConditionV1Schema = z.strictObject({
  kind: z.literal('list_changed'),
  producer: WorkflowAuthoredProducerRefSchema,
  change: z.enum(['new', 'gone', 'new_unanswered']),
});
export type WorkflowListChangeConditionV1 = z.infer<typeof WorkflowListChangeConditionV1Schema>;

export type WorkflowCondition =
  | WorkflowListChangeConditionV1
  | Readonly<{ kind: 'exists'; value: WorkflowValueReference }>
  | Readonly<{
    kind: 'compare';
    operator: WorkflowCompareOperator;
    left: WorkflowValueReference;
    right: WorkflowValueReference;
  }>
  | WorkflowSeriesCondition
  | Readonly<{ kind: 'all'; conditions: readonly WorkflowCondition[] }>
  | Readonly<{ kind: 'any'; conditions: readonly WorkflowCondition[] }>
  | Readonly<{ kind: 'not'; condition: WorkflowCondition }>;

function createWorkflowDraftSeriesConditionSchemas(emptyNumber: z.ZodMiniType<number>) {
  const draftNumber = (schema: z.ZodMiniType<number>) => z.union([schema, emptyNumber]);
  const changeFields = {
    minAbsoluteChange: draftNumber(workflowMetricAnomalyPolicyShape.minAbsoluteChange),
    minPercentChange: draftNumber(workflowMetricAnomalyPolicyShape.minPercentChange),
  };
  const cooldownMs = draftNumber(workflowMetricConditionShape.cooldownMs);
  return [
    z.extend(WorkflowMetricAnomalyConditionV1Schema, {
      ...changeFields, cooldownMs, robustScoreThreshold: draftNumber(workflowMetricAnomalyPolicyShape.robustScoreThreshold),
    }),
    z.extend(WorkflowPercentChangeConditionV1Schema, {
      ...changeFields, cooldownMs, percentThreshold: draftNumber(workflowPercentChangePolicyShape.percentThreshold),
    }),
    z.strictObject({ ...workflowThresholdConditionShape, cooldownMs, threshold: draftNumber(workflowThresholdPolicyShape.threshold) }),
  ] as const;
}

function createWorkflowConditionSchema(stored = false, emptyNumber?: z.ZodMiniType<number>): z.ZodMiniType<WorkflowCondition> {
  const series = emptyNumber === undefined ? workflowSeriesConditionSchemas : createWorkflowDraftSeriesConditionSchemas(emptyNumber);
  const exists = z.strictObject({ kind: z.literal('exists'), value: WorkflowValueReferenceSchema });
  const compare = z.strictObject({
    kind: z.literal('compare'),
    operator: z.enum(WORKFLOW_COMPARE_OPERATORS),
    left: WorkflowValueReferenceSchema,
    right: WorkflowValueReferenceSchema,
  });
  const all = z.strictObject({ kind: z.literal('all'), conditions: z.array(z.unknown()).check(z.minLength(1)) });
  const any = z.strictObject({ kind: z.literal('any'), conditions: z.array(z.unknown()).check(z.minLength(1)) });
  const not = z.strictObject({ kind: z.literal('not'), condition: z.unknown() });
  const leaves = [exists, compare, WorkflowListChangeConditionV1Schema, ...series] as const;
  const canonicalShallow = z.discriminatedUnion('kind', [...leaves, all, any, not]);
  const shallow = stored ? createStoredReadSchema(canonicalShallow) : canonicalShallow;
  // Conditions have no authored depth cap. Parse their recursive edges with an
  // explicit stack, retaining paths lazily so a valid deep chain stays linear.
  type Path = { parent?: Path; segment: string | number };
  const issuePath = (path?: Path): (string | number)[] => {
    const segments: (string | number)[] = [];
    for (let cursor = path; cursor; cursor = cursor.parent) segments.push(cursor.segment);
    return segments.reverse();
  };
  const schema = z.pipe(z.unknown(), z.transform((value, context): WorkflowCondition => {
    let output: unknown;
    let failed = false;
    const ancestors = new WeakSet<object>();
    type Task = { value: unknown; path?: Path; assign: (value: unknown) => void } | { finish: object };
    const pending: Task[] = [{ value, assign: (parsed) => { output = parsed; } }];
    while (pending.length) {
      const task = pending.pop()!;
      if ('finish' in task) { ancestors.delete(task.finish); continue; }
      if (task.value !== null && typeof task.value === 'object') {
        if (ancestors.has(task.value)) {
          context.issues.push({ code: 'custom', path: issuePath(task.path), message: 'Workflow conditions cannot contain cycles', input: context.value });
          failed = true;
          continue;
        }
        ancestors.add(task.value);
        pending.push({ finish: task.value });
      }
      const parsed = shallow.safeParse(task.value);
      if (!parsed.success) {
        failed = true;
        for (const issue of parsed.error.issues) context.issues.push({ ...issue, path: [...issuePath(task.path), ...issue.path], input: ('input' in issue ? issue.input ?? context.value : context.value) } as z.core.$ZodRawIssue);
        continue;
      }
      const node = parsed.data;
      task.assign(node);
      if (node.kind === 'not') {
        pending.push({ value: node.condition, path: { parent: task.path, segment: 'condition' },
          assign: (child) => { node.condition = child; } });
      } else if (node.kind === 'all' || node.kind === 'any') {
        const parent = { parent: task.path, segment: 'conditions' };
        for (let index = node.conditions.length - 1; index >= 0; index -= 1) {
          pending.push({ value: node.conditions[index], path: { parent, segment: index },
            assign: (child) => { node.conditions[index] = child; } });
        }
      }
    }
    // All nodes and value references have passed their canonical field schemas.
    return failed ? z.NEVER : output as WorkflowCondition;
  }));
  // Export the same recursive declaration graph to Action/SDK JSON Schema
  // consumers, without making it a competing recursive runtime parser.
  const projection: z.ZodMiniType<WorkflowCondition> = z.lazy(() => z.discriminatedUnion('kind', [...leaves,
    z.extend(all, { conditions: z.array(schema).check(z.minLength(1)) }),
    z.extend(any, { conditions: z.array(schema).check(z.minLength(1)) }),
    z.extend(not, { condition: schema }),
  ])) as z.ZodMiniType<WorkflowCondition>;
  schema._zod.processJSONSchema = (context, _json, params) => {
    context.reused = 'ref';
    z.core.process(projection, context, params);
    context.seen.get(schema)!.ref = projection;
  };
  return schema;
}

export const WorkflowConditionSchema = defineStoredReadProjection(createWorkflowConditionSchema(),
  () => createWorkflowConditionSchema(true));

export function createWorkflowDraftConditionSchema(emptyNumber: z.ZodMiniType<number>): z.ZodMiniType<WorkflowCondition> {
  return createWorkflowConditionSchema(false, emptyNumber);
}

/**
 * Conversation continuity is authored separately from workspace continuity and
 * from dataflow: reusing a conversation never implies reusing a workspace, and
 * sharing a workspace never implies sharing history.
 */
export const WorkflowConversationSelectionSchema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('shared_run') }),
  z.strictObject({
    kind: z.literal('fresh'),
    /** Allocated by the target Session owner from this invocation's creation key. */
    directory: z.optional(SessionNonPathDirectoryIntentV1Schema),
  }),
  z.strictObject({ kind: z.literal('origin_session') }),
  z.strictObject({ kind: z.literal('input'), name: WorkflowInputNameSchema }),
  z.strictObject({ kind: z.literal('from_step'), producer: WorkflowAuthoredProducerRefSchema }),
  z.strictObject({
    kind: z.literal('existing_session'),
    sessionId: z.string().check(z.minLength(1)),
    machineId: z.string().check(z.minLength(1)),
  }),
]));
export type WorkflowConversationSelection = z.infer<typeof WorkflowConversationSelectionSchema>;

/** Every reference kind that names another block, so scope validation has one walker. */
export function collectWorkflowConditionValueReferences(
  condition: WorkflowCondition,
): readonly WorkflowValueReference[] {
  const collected: WorkflowValueReference[] = [];
  const pending: WorkflowCondition[] = [condition];
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (isWorkflowSeriesCondition(current)) {
      collected.push(current.series);
      continue;
    }
    switch (current.kind) {
      case 'list_changed':
        collected.push({ kind: 'result', producer: current.producer, path: [] });
        break;
      case 'exists':
        collected.push(current.value);
        break;
      case 'compare':
        collected.push(current.left, current.right);
        break;
      case 'all':
      case 'any':
        for (const nested of current.conditions) pending.push(nested);
        break;
      case 'not':
        pending.push(current.condition);
        break;
    }
  }
  return collected;
}
