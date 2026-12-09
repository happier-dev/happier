import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { WorkflowDefinitionV1Schema } from '../workflowV1.js';
import { AutomationScheduleTriggerInputSchema, AutomationSessionLifecycleAuthoredTriggerInputSchema, AutomationTriggerDefinitionInputSchema } from '../../automations/automationTriggerDefinition.js';
import { AutomationSessionSubjectV1Schema } from '../../automations/automationSubjectV1.js';
import { PluginUiOpenAutomationEventRequestV1Schema } from '../../plugins/ui/hostApiRequests.js';
import { getWorkflowStarterExamplesV1, WORKFLOW_STARTER_EXAMPLE_KEYS_V1 } from './examples.js';

export const WorkflowStarterSessionTargetV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: z.string().check(z.minLength(1)), machineId: z.string().check(z.minLength(1)),
  serverId: z.optional(AutomationSessionSubjectV1Schema.shape.serverId),
}));
export const WorkflowStarterExampleV1Schema = lazyZodSchema(() => z.strictObject({
  key: z.enum(WORKFLOW_STARTER_EXAMPLE_KEYS_V1), titleKey: z.string().check(z.minLength(1)), descriptionKey: z.string().check(z.minLength(1)),
  definition: WorkflowDefinitionV1Schema,
  eventSeed: z.optional(PluginUiOpenAutomationEventRequestV1Schema),
  triggerSeed: z.optional(z.union([AutomationScheduleTriggerInputSchema,
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.omit(AutomationSessionLifecycleAuthoredTriggerInputSchema, { subject: true }))])),
}));
export const WORKFLOW_STARTERS_LIST_DEFAULT_LIMIT_V1 = 50;
export const WORKFLOW_STARTERS_LIST_MAX_LIMIT_V1 = 100;

export const WorkflowStarterListItemV1Schema = lazyZodSchema(() => z.strictObject({
  key: z.enum(WORKFLOW_STARTER_EXAMPLE_KEYS_V1), titleKey: z.string().check(z.minLength(1)), descriptionKey: z.string().check(z.minLength(1)),
  definition: z.optional(WorkflowDefinitionV1Schema),
  eventSeed: z.optional(PluginUiOpenAutomationEventRequestV1Schema),
  triggerSeed: z.optional(z.union([AutomationScheduleTriggerInputSchema,
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.omit(AutomationSessionLifecycleAuthoredTriggerInputSchema, { subject: true }))])),
}));
export const WorkflowStartersListInputV1Schema = lazyZodSchema(() => z.strictObject({
  includeDefinitions: z.optional(z.boolean()),
  limit: z.optional(z.number().check(z.int(), z.positive(), z.lte(WORKFLOW_STARTERS_LIST_MAX_LIMIT_V1))),
  cursor: z.optional(z.number().check(z.int(), z.nonnegative())),
  query: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(256))),
}));
export const WorkflowStartersListResultV1Schema = lazyZodSchema(() => z.strictObject({
  examples: z.array(WorkflowStarterListItemV1Schema),
  totalCount: z.optional(z.number().check(z.int(), z.nonnegative())),
  hasMore: z.optional(z.boolean()),
  nextCursor: z.optional(z.number().check(z.int(), z.nonnegative())),
  definitionsIncluded: z.optional(z.boolean()),
}));

export function listWorkflowStarterExamplesV1(
  input: z.infer<typeof WorkflowStartersListInputV1Schema> = {},
): z.infer<typeof WorkflowStartersListResultV1Schema> {
  const includeDefinitions = input.includeDefinitions === true;
  const needle = input.query?.trim().toLocaleLowerCase();
  const all = getWorkflowStarterExamplesV1();
  const filtered = needle
    ? all.filter((entry) =>
        entry.key.toLocaleLowerCase().includes(needle)
        || entry.titleKey.toLocaleLowerCase().includes(needle)
        || entry.descriptionKey.toLocaleLowerCase().includes(needle),
      )
    : all;
  const start = input.cursor ?? 0;
  const limit = input.limit ?? WORKFLOW_STARTERS_LIST_DEFAULT_LIMIT_V1;
  const slice = filtered.slice(start, start + limit);
  const examples = includeDefinitions
    ? slice
    : slice.map(({ definition: _definition, ...summary }) => summary);
  const nextOffset = start + slice.length;
  const hasMore = nextOffset < filtered.length;
  return {
    examples,
    totalCount: filtered.length,
    hasMore,
    ...(hasMore ? { nextCursor: nextOffset } : {}),
    definitionsIncluded: includeDefinitions,
  };
}
export const WorkflowStartersResolveInputV1Schema = lazyZodSchema(() => z.strictObject({
  key: z.enum(WORKFLOW_STARTER_EXAMPLE_KEYS_V1),
  session: z.optional(WorkflowStarterSessionTargetV1Schema), timezone: z.optional(z.nullable(z.string())),
}));
export const WorkflowStartersResolveResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('requires_session') }),
  z.strictObject({ status: z.literal('ready'), example: (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(WorkflowStarterExampleV1Schema, {
    trigger: z.optional(AutomationTriggerDefinitionInputSchema), sessionTarget: z.optional(WorkflowStarterSessionTargetV1Schema),
  })) }),
]));
