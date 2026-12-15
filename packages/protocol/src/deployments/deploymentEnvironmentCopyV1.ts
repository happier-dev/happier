import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { PluginContributionIdentityV1Schema } from '../plugins/contributionIdentity.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { DeploymentIdentifierV1Schema as id, DeploymentRevisionV1Schema as revision } from './deploymentIdentifiersV1.js';
import { DeploymentSecretBindingSourceV1Schema, DeploymentNonSecretVariableBindingSourceV1Schema,
  EnvironmentSecretBindingIdentityV1Schema, EnvironmentSecretBindingStoredReadV1Schema,
  environmentSecretBindingIdentityV1, DeploymentTextV1Schema } from './storedAppInputV1.js';

/** Only this non-content source/CAS reference crosses the Home storage boundary. */
export const DeploymentEnvironmentCopySourceV1Schema = lazyZodSchema(() => z.strictObject({ environmentId: id, expectedRevision: revision }));
export type DeploymentEnvironmentCopySourceV1 = z.infer<typeof DeploymentEnvironmentCopySourceV1Schema>;

/** Full declared provision input, authored with a new explicit credential selection. */
export const DeploymentEnvironmentCopyProvisionV1Schema = lazyZodSchema(() => z.strictObject({
  action: asProtocolZod(PluginContributionIdentityV1Schema), input: z.record(z.string(), StrictJsonValueSchema),
}));
export type DeploymentEnvironmentCopyProvisionV1 = z.infer<typeof DeploymentEnvironmentCopyProvisionV1Schema>;

const binding = () => ({ binding: EnvironmentSecretBindingIdentityV1Schema });
const secretChoice = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ ...binding(), kind: z.literal('omit') }),
  z.strictObject({ ...binding(), kind: z.literal('useSameReference') }),
  z.strictObject({ ...binding(), kind: z.literal('rebind'), source: DeploymentSecretBindingSourceV1Schema }),
]));
const valueChoice = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ ...binding(), kind: z.literal('omit') }),
  z.strictObject({ ...binding(), kind: z.literal('include') }),
  z.strictObject({ ...binding(), kind: z.literal('remap'), source: DeploymentNonSecretVariableBindingSourceV1Schema }),
]));
const restoreChoice = lazyZodSchema(() => z.strictObject({ targetLinkId: id, kind: z.literal('restoreBackup'),
  service: id, deploymentId: id, snapshotId: id, backupOperationId: id }));
const dataChoice = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ targetLinkId: id, kind: z.literal('omit') }),
  z.strictObject({ targetLinkId: id, kind: z.literal('reuse'),
    bindings: z.optional(z.array(EnvironmentSecretBindingIdentityV1Schema)) }),
  z.strictObject({ targetLinkId: id, kind: z.literal('createEmpty'), provision: DeploymentEnvironmentCopyProvisionV1Schema }),
  restoreChoice,
]));

/** Decisions name every source row; source preparation checks completeness and row kinds. */
export const DeploymentEnvironmentCopyChoicesV1Schema = lazyZodSchema(() => z.strictObject({
  secrets: z.array(secretChoice), values: z.array(valueChoice), data: z.array(dataChoice),
  retainPreviousDeployments: z.optional(z.enum(['copy', 'default'])),
}).check(z.refine(choices => {
  const bindings = [...choices.secrets, ...choices.values].map(choice => environmentSecretBindingIdentityV1(choice.binding));
  return new Set(bindings).size === bindings.length
    && new Set(choices.data.map(choice => JSON.stringify(choice.kind === 'restoreBackup'
      ? [choice.targetLinkId, choice.service] : [choice.targetLinkId]))).size === choices.data.length;
}, { message: 'Each copied binding or data attachment has one explicit decision.' })));
export type DeploymentEnvironmentCopyChoicesV1 = z.infer<typeof DeploymentEnvironmentCopyChoicesV1Schema>;

export const DeploymentEnvironmentCopyFromV1Schema = lazyZodSchema(() => z.extend(DeploymentEnvironmentCopySourceV1Schema, {
  choices: DeploymentEnvironmentCopyChoicesV1Schema,
}));
export type DeploymentEnvironmentCopyFromV1 = z.infer<typeof DeploymentEnvironmentCopyFromV1Schema>;

/** A source pointer for the person-started Restore Action. Restore owns admission and the repository read. */
export const DeploymentEnvironmentCopyRestoreV1Schema = lazyZodSchema(() => z.strictObject({
  service: id, deploymentId: id,
  source: z.strictObject({ kind: z.literal('repository'), snapshotId: id, backupOperationId: id,
    origin: z.strictObject({ environmentId: id, targetLinkId: id }) }),
}));

/** Exact Action custody only. Fresh destination grants still belong to bindings.set. */
export const DeploymentEnvironmentCopyPlanV1Schema = lazyZodSchema(() => z.strictObject({
  bindings: z.array(EnvironmentSecretBindingStoredReadV1Schema), sourceRuntimeTargetLinkId: z.optional(id),
  data: z.optional(z.array(z.strictObject({ targetLinkId: id, targetId: id, targetKind: id,
    contribution: asProtocolZod(PluginContributionIdentityV1Schema), provision: DeploymentEnvironmentCopyProvisionV1Schema }))),
  restores: z.optional(z.array(DeploymentEnvironmentCopyRestoreV1Schema)),
}).check(z.refine(plan => new Set(plan.bindings.map(environmentSecretBindingIdentityV1)).size === plan.bindings.length,
  { message: 'Copied bindings retain unique purpose identities.' })));
export type DeploymentEnvironmentCopyPlanV1 = z.infer<typeof DeploymentEnvironmentCopyPlanV1Schema>;

/** Review describes decisions, never secret references, values, grants or provider credentials. */
export const DeploymentEnvironmentCopyReviewV1Schema = lazyZodSchema(() => z.strictObject({
  sourceEnvironmentId: id, sourceRevision: revision,
  omitted: z.array(DeploymentTextV1Schema), included: z.array(DeploymentTextV1Schema),
  storageNotices: z.optional(z.array(z.strictObject({ service: DeploymentTextV1Schema,
    setting: z.string().check(z.regex(/^[_a-zA-Z][_a-zA-Z0-9]*$/u)) }))),
}));
export type DeploymentEnvironmentCopyReviewV1 = z.infer<typeof DeploymentEnvironmentCopyReviewV1Schema>;
