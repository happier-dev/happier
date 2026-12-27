import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { WorkflowDefinitionV1Schema } from './workflowV1.js';
import { WorkflowDefinitionRefV1StringSchema, parseWorkflowDefinitionRefV1, formatWorkflowDefinitionRefV1 } from './workflowDefinitionRefV1.js';
import type { PluginWorkflowContributionV1 } from '../plugins/contributions/workflowDeclarationV1.js';
import { resolvePluginLocalizedStringV2Text } from '../plugins/contributions/publicTypes.js';

/** Serving descriptor codec, independent of catalog semantic normalization. */
export const WorkflowPluginSourceV1Schema = lazyZodSchema(() => z.strictObject({
  workflow: WorkflowDefinitionRefV1StringSchema,
  pluginId: z.string().check(z.minLength(1)),
  version: z.string().check(z.minLength(1)),
  title: z.string().check(z.minLength(1)),
  description: z.optional(z.string()),
  definition: WorkflowDefinitionV1Schema,
}).check(z.superRefine((source, context) => {
  const ref = parseWorkflowDefinitionRefV1(source.workflow);
  if (ref?.kind !== 'plugin' || ref.contribution.pluginId !== source.pluginId) {
    context.addIssue({ code: 'custom', path: ['workflow'], message: 'Workflow must belong to its declared plugin' });
  }
})));
export type WorkflowPluginSourceV1 = z.infer<typeof WorkflowPluginSourceV1Schema>;
/** An absent inventory means there is no answer from its Machine; an empty inventory is authoritative. */
export type WorkflowPluginSourceReaderV1 = (workflow?: string, signal?: AbortSignal) =>
    readonly WorkflowPluginSourceV1[] | undefined | Promise<readonly WorkflowPluginSourceV1[] | undefined>;

/**
 * Projects an admitted contribution; semantic admission owns qualification and validation. The App supplies
 * `readText` for its language; every other reader keeps the authored text.
 */
export function projectWorkflowPluginSourceV1(input: Readonly<{
  pluginId: string; pluginVersion: string; definition: PluginWorkflowContributionV1;
}>, readText: (pluginId: string, value: unknown) => string = (_pluginId, value) => resolvePluginLocalizedStringV2Text(value)): WorkflowPluginSourceV1 {
  const { id, title, description, definition } = input.definition;
  return { title: readText(input.pluginId, title), definition,
    ...(description === undefined ? {} : { description: readText(input.pluginId, description) }), pluginId: input.pluginId, version: input.pluginVersion,
    workflow: formatWorkflowDefinitionRefV1({ kind: 'plugin', contribution: { pluginId: input.pluginId, localId: id } }) };
}
