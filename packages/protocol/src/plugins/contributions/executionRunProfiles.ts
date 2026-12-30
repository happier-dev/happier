import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { asProtocolZod } from "../actions/internalProtocolZodAdapter.js";

import { PluginContributionLocalIdSchema } from '../contributionIdentity.js';
import { ExecutionRunIntentSchema } from '../../execution/runs/runPrimitives.js';
import { PluginSourceCustodyV1Schema } from '../runtime/sourceCustody.js';
import { isRecursivelyClosedPluginJsonSchemaV2 } from './jsonSchema.js';
import { createInputHintsSchemasWithStaticOptionsOnly, InputOptionValueSchema } from '../../inputs/inputFields.js';
import {
  PluginAvailabilityDescriptorV2Schema,
  PluginContributionReferenceV2Schema,
  PluginJsonValueV2Schema,
  PluginJsonSchemaV2Schema,
  PluginLocalizedStringV2Schema,
} from './publicTypes.js';

export const PluginExecutionRunProfileActionReferenceV2Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('contributionAction'),
  action: asProtocolZod(PluginContributionReferenceV2Schema),
}));
export type PluginExecutionRunProfileActionReferenceV2 = z.infer<typeof PluginExecutionRunProfileActionReferenceV2Schema>;

const ProfileOptionsInputHintsSchema = createInputHintsSchemasWithStaticOptionsOnly(
  PluginLocalizedStringV2Schema,
  InputOptionValueSchema,
).hintsSchema;

export const ExecutionRunProfileEstimateSchema = lazyZodSchema(() => z.strictObject({
  count: z.int().check(z.minimum(0)),
  unit: z.enum(['files', 'slices']),
}));

export type ExecutionRunProfileEstimate = z.infer<typeof ExecutionRunProfileEstimateSchema>;

function hasDeclaredEstimateAction(profile: {
  estimateAction?: string;
  actions?: readonly PluginExecutionRunProfileActionReferenceV2[];
}): boolean {
  return profile.estimateAction === undefined || profile.actions?.some(({ action }) => action === profile.estimateAction) === true;
}

export const PluginExecutionRunProfileContributionV2Schema = lazyZodSchema(() => z.strictObject({
  id: asProtocolZod(PluginContributionLocalIdSchema),
  intent: ExecutionRunIntentSchema,
  title: PluginLocalizedStringV2Schema,
  description: z.optional(PluginLocalizedStringV2Schema),
  promptAsset: asProtocolZod(PluginContributionReferenceV2Schema),
  defaults: z.strictObject({
    retention: z.enum(['ephemeral', 'resumable']),
    runClass: z.enum(['bounded', 'longLived']),
    io: z.enum(['requestResponse', 'streaming']),
  }),
  compatibleAgents: z.array(asProtocolZod(PluginContributionReferenceV2Schema)).check(z.minLength(1)),
  actions: z.optional(z.array(PluginExecutionRunProfileActionReferenceV2Schema)),
  /** Local Action in actions. Its declaration must set readOnly: true. It counts work on request with { cwd, options, reviewer?: { agentId?, modelId? } }. */
  estimateAction: z.optional(asProtocolZod(PluginContributionLocalIdSchema)),
  optionsSchema: z.optional(PluginJsonSchemaV2Schema.check(z.refine(
    (schema) => schema.type === 'object' && isRecursivelyClosedPluginJsonSchemaV2(schema),
    'Execution-run options must declare a recursively closed object schema',
  ))),
  /** Only these declared option paths are public form controls; other schema properties stay unrendered. */
  optionsInputHints: z.optional(ProfileOptionsInputHintsSchema),
  availability: z.optional(PluginAvailabilityDescriptorV2Schema),
  metadata: z.optional(z.record(z.string(), PluginJsonValueV2Schema)),
}).check(z.refine(hasDeclaredEstimateAction, { path: ['estimateAction'], message: 'Estimate Action must be listed as a local profile Action' })));
export type PluginExecutionRunProfileContributionV2 = z.infer<typeof PluginExecutionRunProfileContributionV2Schema>;

/** Machine inventory projection of the same contributor-owned profile declaration. */
export const ExecutionRunProfileDescriptorSchema = lazyZodSchema(() => z.strictObject({
  ...PluginExecutionRunProfileContributionV2Schema.shape,
  id: z.string(),
  compatibleAgents: z.array(z.string()).check(z.minLength(1)),
  sourceCustody: z.nullable(PluginSourceCustodyV1Schema),
  available: z.boolean(),
  unavailableCode: z.optional(z.string()),
}).check(z.refine(hasDeclaredEstimateAction, { path: ['estimateAction'], message: 'Estimate Action must be listed as a local profile Action' })));
export type ExecutionRunProfileDescriptor = z.infer<typeof ExecutionRunProfileDescriptorSchema>;
