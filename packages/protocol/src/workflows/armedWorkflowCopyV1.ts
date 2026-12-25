import type { AutomationArmingGrantV1 } from '../automations/automationApiV3.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { WorkflowDefinitionMetadataV1Schema, WorkflowDefinitionSavedByV1Schema } from './workflowDefinitionV1.js';
import { parseWorkflowDefinitionRefV1, WorkflowDefinitionRefV1StringSchema } from './workflowDefinitionRefV1.js';
import { WorkflowArtifactRevisionV1Schema } from './workflowIdsV1.js';
import { WorkflowDefinitionV1Schema } from './workflowV1.js';

/** Present exactly for a Workflow somebody saved: which version this is and who saved it. */
const savedVersionFields = () => ({
  revision: z.optional(WorkflowArtifactRevisionV1Schema),
  savedBy: z.optional(z.nullable(WorkflowDefinitionSavedByV1Schema)),
});

/**
 * The Workflow a trigger starts and every Workflow inside it, as the person's device opened them when it saved the trigger.
 * The computer that starts the Run can't open the person's Library, so it runs exactly these versions and no other.
 */
export const ArmedWorkflowCopyV1Schema = lazyZodSchema(() => z.strictObject({
  /** The Workflow the trigger names. Absent when the trigger holds its own steps. */
  target: z.optional(z.strictObject({
    ref: WorkflowDefinitionRefV1StringSchema,
    definition: WorkflowDefinitionV1Schema,
    metadata: z.optional(WorkflowDefinitionMetadataV1Schema),
    ...savedVersionFields(),
    /** Version of a Workflow that comes with Happier or a plugin. */
    version: z.optional(z.union([z.string(), z.number()])),
  }).check(z.refine(target => parseWorkflowDefinitionRefV1(target.ref)?.kind === 'artifact'
    ? target.revision !== undefined && target.metadata !== undefined : target.version !== undefined))),
  children: z.record(WorkflowDefinitionRefV1StringSchema, z.strictObject({
    definition: WorkflowDefinitionV1Schema, ...savedVersionFields(),
  })),
}));
export type ArmedWorkflowCopyV1 = z.infer<typeof ArmedWorkflowCopyV1Schema>;

/** Who can open a sealed start. */
const ArmedWorkflowHolderV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('computer'), accountId: z.string().check(z.minLength(1)),
    machineId: z.string().check(z.minLength(1)), installationId: z.string().check(z.minLength(1)) }),
  z.strictObject({ kind: z.literal('home') }),
  z.strictObject({ kind: z.literal('broker'), brokerId: z.string().check(z.minLength(1)) }),
]));
export type ArmedWorkflowHolderV1 = z.infer<typeof ArmedWorkflowHolderV1Schema>;

/**
 * Which saved versions a sealed start holds and who can open it. It stays in the trigger's own encrypted content, so a
 * later save compares with what the person confirmed and not with what the Home says about it.
 */
export const ArmedWorkflowVersionsV1Schema = lazyZodSchema(() => z.strictObject({
  bodyVersions: z.record(WorkflowDefinitionRefV1StringSchema, z.number().check(z.int(), z.nonnegative())),
  holder: z.optional(ArmedWorkflowHolderV1Schema),
}));
export type ArmedWorkflowVersionsV1 = z.infer<typeof ArmedWorkflowVersionsV1Schema>;

export function readArmedWorkflowHolderV1(grant: AutomationArmingGrantV1): ArmedWorkflowHolderV1 | undefined {
  if (grant.issuerMode === 'private_provision_broker') return { kind: 'broker', brokerId: grant.brokerArm.brokerId };
  if (grant.issuerMode === 'hosted_escrow') return { kind: 'home' };
  const delegate = grant.armingDelegation?.delegate;
  return delegate?.kind === 'teamController'
    ? { kind: 'computer', accountId: delegate.accountId, machineId: delegate.machineId, installationId: delegate.installationId } : undefined;
}

/** Every saved Workflow in a copy, with who saved it. One from the library without its version was saved by nobody known. */
export function listArmedSavedWorkflowsV1(copy: ArmedWorkflowCopyV1) {
  return [...(copy.target ? [[copy.target.ref, copy.target] as const] : []), ...Object.entries(copy.children)]
    .flatMap(([ref, { revision, savedBy }]) => revision || parseWorkflowDefinitionRefV1(ref)?.kind === 'artifact'
      ? [{ ref, bodyVersion: revision?.bodyVersion ?? 0, savedBy: revision && savedBy ? savedBy : null }] : []);
}
