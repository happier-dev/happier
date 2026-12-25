import type { AutomationArmingGrantV1 } from '../automations/automationApiV3.js';
import { QualifiedConnectedAccountRefSchema, sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '../connect/qualifiedConnectedAccountPersistence.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { z } from '../zodRuntimePolicy.js';
import { WorkflowDefinitionMetadataV1Schema, WorkflowDefinitionSavedByV1Schema } from './workflowDefinitionV1.js';
import { parseWorkflowDefinitionRefV1, WorkflowDefinitionRefV1StringSchema } from './workflowDefinitionRefV1.js';
import { WorkflowArtifactRevisionV1Schema } from './workflowIdsV1.js';
import { WorkflowDefinitionV1Schema } from './workflowV1.js';
import { isWorkflowVersionOfOwnerV1 } from './workflowVersionOwnerV1.js';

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
    machineId: z.string().check(z.minLength(1)), installationId: z.string().check(z.minLength(1)),
    /** The key the person's own save sealed to. Only that key gets a newer copy without them. An arm has none: its grant names its computer. */
    installationXWingPublicKey: z.optional(z.string().check(z.minLength(1))) }),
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
  /** Which version of each AI account the copy on another person's computer holds, as `readKeptAccountVersionV1` says. */
  accounts: z.optional(z.array(z.strictObject({
    account: asProtocolZod(QualifiedConnectedAccountRefSchema), credentialRevision: z.nullable(z.string()),
  }))),
}));
export type ArmedWorkflowVersionsV1 = z.infer<typeof ArmedWorkflowVersionsV1Schema>;

export function readArmedWorkflowHolderV1(grant: AutomationArmingGrantV1): ArmedWorkflowHolderV1 | undefined {
  if (grant.issuerMode === 'private_provision_broker') return { kind: 'broker', brokerId: grant.brokerArm.brokerId };
  if (grant.issuerMode === 'hosted_escrow') return { kind: 'home' };
  const delegate = grant.armingDelegation?.delegate;
  return delegate?.kind === 'teamController'
    ? { kind: 'computer', accountId: delegate.accountId, machineId: delegate.machineId, installationId: delegate.installationId } : undefined;
}

/** Nobody pressed Save, so only versions the owner or their own Agent saved go along, and never an older one than the start holds. */
export function mayRenewArmedWorkflowV1(copy: ArmedWorkflowCopyV1, held: ArmedWorkflowVersionsV1 | undefined, ownerAccountId: string): boolean {
  const saved = listArmedSavedWorkflowsV1(copy);
  return isWorkflowVersionOfOwnerV1(saved.map(({ savedBy }) => savedBy), ownerAccountId)
    && saved.every(({ ref, bodyVersion }) => bodyVersion >= (held?.bodyVersions[ref] ?? 0));
}

/** The version of an AI account beside a kept copy. `null`: the person has no such account. An account from before versions has one name for all. */
export function readKeptAccountVersionV1(account: Readonly<{ credentialRevision: string | null }> | null | undefined): string | null {
  return account ? account.credentialRevision ?? 'unversioned' : null;
}

/** Whether the copy another person's computer keeps holds an AI account as it no longer is. `null`: there is no such copy. */
export function readKeptAccountsStateV1(set: Readonly<{ enabled: boolean; arming?: unknown;
  context?: Readonly<{ armedWorkflow?: ArmedWorkflowVersionsV1 }> | undefined; placements?: readonly Readonly<{ machineId: string }>[] }>,
accounts: readonly Readonly<{ ref: QualifiedConnectedAccountRef; credentialRevision: string | null }>[]): 'current' | 'outdated' | null {
  const { holder, accounts: held = [] } = set.context?.armedWorkflow ?? {};
  if (!set.enabled || set.arming || holder?.kind !== 'computer' || !set.placements?.some(({ machineId }) => machineId === holder.machineId)) return null;
  return held.every(({ account, credentialRevision }) =>
    readKeptAccountVersionV1(accounts.find(({ ref }) => sameQualifiedConnectedAccountRef(ref, account))) === credentialRevision) ? 'current' : 'outdated';
}

/** Every saved Workflow in a copy, with who saved it. One from the library without its version was saved by nobody known. */
export function listArmedSavedWorkflowsV1(copy: ArmedWorkflowCopyV1) {
  return [...(copy.target ? [[copy.target.ref, copy.target] as const] : []), ...Object.entries(copy.children)]
    .flatMap(([ref, { revision, savedBy }]) => revision || parseWorkflowDefinitionRefV1(ref)?.kind === 'artifact'
      ? [{ ref, bodyVersion: revision?.bodyVersion ?? 0, savedBy: revision && savedBy ? savedBy : null }] : []);
}
