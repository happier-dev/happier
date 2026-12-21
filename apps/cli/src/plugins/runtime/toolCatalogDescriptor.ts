import { ActionDefinitionSummaryV1Schema } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { ActionSafetySchema } from '@happier-dev/protocol/actions/safetyVocabulary';
import { InputHintsSchema as ActionInputHintsSchema } from '@happier-dev/protocol/inputs/inputFields';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import { PluginActionAvailabilityV2Schema, PluginActionDefinitionExamplesV1Schema } from '@happier-dev/protocol/plugins/actions/v2';
import { PluginJsonSchemaV2Schema } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { z } from 'zod/mini';

/** The executable catalog descriptor carried by selected Runner tools. */
export const PluginToolCatalogDescriptorSchema = lazyZodSchema(() => z.strictObject({
  toolId: z.string().check(z.trim(), z.minLength(1), z.maxLength(1_024)),
  actionId: z.string().check(z.trim(), z.minLength(1), z.maxLength(1_024)),
  name: z.string().check(z.trim(), z.minLength(1), z.maxLength(4_096)),
  title: z.string().check(z.trim(), z.minLength(1), z.maxLength(4_096)),
  description: z.string().check(z.trim(), z.minLength(1), z.maxLength(4_096)),
  inputSchema: PluginJsonSchemaV2Schema,
  contextualDefaults: ActionDefinitionSummaryV1Schema.shape.contextualDefaults,
  outputSchema: z.optional(PluginJsonSchemaV2Schema),
  inputHints: z.optional(ActionInputHintsSchema),
  safety: z.optional(ActionSafetySchema),
  actionDefinition: z.optional(z.strictObject({
    id: ActionDefinitionSummaryV1Schema.shape.id,
    safety: z.optional(ActionDefinitionSummaryV1Schema.shape.safety),
    sideEffectClass: ActionDefinitionSummaryV1Schema.shape.sideEffectClass,
    returnsContent: ActionDefinitionSummaryV1Schema.shape.returnsContent,
  })),
  examples: z.optional(PluginActionDefinitionExamplesV1Schema),
  promptSnippet: z.optional(z.string().check(z.trim(), z.minLength(1))),
  promptGuidelines: z.optional(z.array(z.string().check(z.trim(), z.minLength(1))).check(z.maxLength(256))),
  availability: z.optional(PluginActionAvailabilityV2Schema),
  toolExposure: ActionDefinitionSummaryV1Schema.shape.toolExposure,
  surfaces: z.array(z.enum(['agent', 'mcp', 'cli'])).check(z.minLength(1), z.maxLength(3)),
}));

type ParsedPluginToolCatalogDescriptor = z.infer<typeof PluginToolCatalogDescriptorSchema>;
export type PluginToolCatalogDescriptor = Readonly<Omit<ParsedPluginToolCatalogDescriptor, 'promptGuidelines' | 'surfaces'> & {
  promptGuidelines?: readonly string[];
  surfaces: Readonly<ParsedPluginToolCatalogDescriptor['surfaces']>;
}>;
