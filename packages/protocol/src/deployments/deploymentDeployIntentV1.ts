import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { DeploymentRuntimeContentCasV1Schema } from './deploymentArtifactContentReferenceV1.js';
import { DeploymentPendingDeployV1Schema } from './storedAppInputV1.js';
import { DeploymentHostedCredentialPinV1Schema, DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema } from './deploymentIdentifiersV1.js';
import { DeploymentOnFailureV1Schema, DeploymentSourceIntentV1Schema, DeploymentSourceMethodV1Schema, DeploymentServiceSubsetV1Schema } from './storedAppInputV1.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { projectNativeJsonValueForTransport } from '../json/strictJsonValue.js';
import { BrokerEventWorkflowTriggerV1Schema } from '../broker/brokerPermissionReferenceV1.js';
import { brokerDigestSchemaV1 } from '../broker/brokerEntryV1.js';
import { ScmCommitOidSchema } from '../scm/commitPublication.js';
import { ScmBranchSourceRefSchema } from '../scm/remoteNormalization.js';

import { DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_ROLLBACK_ACTION_ID_V1 } from './deploymentActionIdsV1.js';
import { DeploymentTargetLinkProviderContentV1Schema, type DeploymentTargetLinkProviderContentV1 } from '../plugins/contributions/deploymentTargetRolesV1.js';
import type { DeploymentGitIntegrationSourceIntentV1Schema, DeploymentHostedRepositorySourceIntentV1Schema } from './storedAppInputV1.js';
import { PrivateBrokerDeploymentEffectReviewV1Schema } from './deploymentBrokerEffectV1.js';

import { AccountEncryptionCurrentnessResponseSchema } from '../account/encryptionMode.js';
import { SavedSecretResourceMaterialV1Schema } from '../account/settings/savedSecretCatalogV1.js';

export { DeploymentHostedCredentialPinV1Schema };

// `as const` keeps the exact key in inferred results; without it the platform keys widen to string.
export const RAILWAY_DEPLOYMENT_TARGET_KEY_V1 = 'happier.deploy.railway/railway' as const;

export const AUTOMATIC_DEPLOYMENT_ENVIRONMENT_OWNER_CHANGED_MESSAGE_V1 = 'This Environment has a new owner. Open the trigger and save it again.';

/** Authored deploy operands shared by deployment and token preparation. */
export const DeploymentDeploySemanticInputV1Schema = lazyZodSchema(() => z.strictObject({
  serverId: DeploymentIdentifierV1Schema,
  environmentId: DeploymentIdentifierV1Schema,
  targetLinkId: z.optional(DeploymentIdentifierV1Schema),
  sourceIntent: z.optional(DeploymentSourceIntentV1Schema),
  sourceMethod: z.optional(DeploymentSourceMethodV1Schema),
  whenBusy: z.optional(z.enum(['refuse', 'supersede'])),
  onFailure: z.optional(DeploymentOnFailureV1Schema),
  services: z.optional(DeploymentServiceSubsetV1Schema),
}));
export type DeploymentDeploySemanticInputV1 = z.infer<typeof DeploymentDeploySemanticInputV1Schema>;

/** Exact compact intent; preparation pins the current link before approval. */
export const DeploymentDeployIntentInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...DeploymentDeploySemanticInputV1Schema.shape,
  sha: z.optional(ScmCommitOidSchema),
  requestKey: z.optional(DeploymentIdentifierV1Schema),
  retryDeploymentId: z.optional(DeploymentIdentifierV1Schema),
}).check(z.refine(input => input.sha === undefined || input.sourceIntent === undefined,
  { message: 'Select one exact source representation.' }),
  z.refine(input => input.retryDeploymentId === undefined || input.sha !== undefined || input.sourceIntent !== undefined,
  { message: 'Retrying a receipt requires an exact source.' }),
  z.refine(input => input.sha === undefined && input.sourceIntent === undefined
    ? input.targetLinkId !== undefined : input.requestKey !== undefined,
  { message: 'Exact source requests require their originating request key.' })));
export type DeploymentDeployIntentInputV1 = z.infer<typeof DeploymentDeployIntentInputV1Schema>;

export const DeploymentDeployInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...DeploymentRuntimeContentCasV1Schema.shape,
  hostedCredential: z.optional(DeploymentHostedCredentialPinV1Schema),
  whenBusy: z.optional(z.enum(['refuse', 'supersede'])),
  onFailure: z.optional(DeploymentOnFailureV1Schema),
  services: z.optional(DeploymentServiceSubsetV1Schema),
  pendingDeploy: z.optional(DeploymentPendingDeployV1Schema),
}).check(z.refine(input => input.pendingDeploy === undefined || input.whenBusy === 'supersede',
  { message: 'Retaining a pending intent requires explicit supersession.' }),
  z.refine(input => input.pendingDeploy?.t !== 'plain'
    || (input.pendingDeploy.v.requestKey === input.requestKey && input.pendingDeploy.v.targetLinkId === input.targetLinkId),
  { message: 'Pending intent must match the admitted deploy identity.' })));
const priorHostedDeploymentSchema = lazyZodSchema(() => z.strictObject({
  environmentId: DeploymentIdentifierV1Schema, deploymentId: DeploymentIdentifierV1Schema,
  expectedRevision: DeploymentRevisionV1Schema, providerDeploymentId: DeploymentIdentifierV1Schema,
}));

export const HostedDeploymentBrokerEntryV1Schema = lazyZodSchema(() => z.strictObject({
  entryMaterial: SavedSecretResourceMaterialV1Schema,
  accountCurrentness: AccountEncryptionCurrentnessResponseSchema,
}));
export type HostedDeploymentBrokerEntryV1 = z.infer<typeof HostedDeploymentBrokerEntryV1Schema>;

const hostedDeploymentReviewSchema = lazyZodSchema(() => z.strictObject({
  environmentRevision: DeploymentRevisionV1Schema, targetLinkRevision: DeploymentRevisionV1Schema,
  target: DeploymentIdentifierV1Schema, targetLocalId: z.optional(DeploymentIdentifierV1Schema),
  claim: DeploymentTargetLinkProviderContentV1Schema,
  source: z.optional(z.strictObject({
    id: DeploymentIdentifierV1Schema, revision: DeploymentRevisionV1Schema, defaultBranch: z.optional(ScmBranchSourceRefSchema),
  })),
  priorDeployment: z.optional(priorHostedDeploymentSchema),
}));
export type HostedDeploymentReviewV1 = z.infer<typeof hostedDeploymentReviewSchema>;

export function projectHostedDeploymentSourceIntentV1(input: Readonly<{
  source: NonNullable<HostedDeploymentReviewV1['source']>;
  target: string;
  preparedBranch?: string;
  branch?: string;
  commitSha?: string;
}>): z.infer<typeof DeploymentHostedRepositorySourceIntentV1Schema> {
  const { source, target, preparedBranch, branch, commitSha } = input;
  return { kind: 'repositoryRef', projectSourceId: source.id, sourceRevision: source.revision,
    branch: branch ?? (target === 'happier.deploy.cloudflare/cloudflare-workers' && !commitSha
      ? preparedBranch ?? source.defaultBranch : undefined),
    commitSha };
}

/** A link with a signed target is named before it is saved, so its owner can sign that name. */
export function deriveDeploymentTargetLinkIdV1(environmentId: string, requestKey: string): string {
  return computeCanonicalDomainSeparatedDigest('happier:deployment-target-link-id:v1', [environmentId, requestKey]);
}

export type DeploymentTargetClaimSubjectV1 = Readonly<{
  environmentId: string;
  targetLinkId: string;
  /** Plugin id and target kind, as the provider operation names its target. */
  target: string;
  targetLocalId: string | undefined;
  provider: Pick<DeploymentTargetLinkProviderContentV1, 'providerIdentity' | 'providerEnvironment' | 'repositoryAccess' | 'preparedNative'>;
}>;

/** Covers the link row and every link value `projectHostedDeploymentOperationV1` hands to the provider operation. */
export function createDeploymentTargetClaimSigningInputV1(input: DeploymentTargetClaimSubjectV1
  & Readonly<{ homeId: string; accountId: string }>): Uint8Array {
  const { homeId, accountId, environmentId, targetLinkId, target, targetLocalId, provider } = input;
  const { providerIdentity, providerEnvironment, repositoryAccess, preparedNative } = provider;
  const signed = projectNativeJsonValueForTransport({ v: 1, homeId, accountId, environmentId, targetLinkId, target, targetLocalId,
    providerIdentity, providerEnvironment, repositoryAccess, preparedNative });
  return new TextEncoder().encode(`happier:deployment-target-claim:v1\0${createCanonicalJsonSigningInput(signed)}`);
}

type HostedDeploymentRoleAddress = Readonly<{
  serverId: string; environmentId: string; environmentRevision: number;
  targetLinkId: string; targetLinkRevision: number; claim: DeploymentTargetLinkProviderContentV1;
}>;

export function projectHostedDeploymentRoleAddressV1(input: HostedDeploymentRoleAddress) {
  const { serverId, environmentId, environmentRevision, targetLinkId, targetLinkRevision, claim } = input;
  const { credentialPrincipal: principal, providerIdentity, providerEnvironment, repositoryAccess, preparedNative } = claim;
  return {
    v: 1 as const, serverId, environmentId, expectedRevision: environmentRevision,
    targetLinkId, expectedTargetLinkRevision: targetLinkRevision,
    ...(principal.kind === 'account' && principal.target.kind === 'account' ? { credentialRef: principal.target.account } : {}),
    credentialPrincipal: principal, providerIdentity, providerEnvironment, repositoryAccess, preparedNative,
  };
}

export function projectHostedDeploymentOperationV1(input: HostedDeploymentRoleAddress & { actionOperationId: string } & (
  | Readonly<{ role: 'deploy'; sourceIntent: Extract<z.infer<typeof DeploymentGitIntegrationSourceIntentV1Schema>, { kind: 'repository' | 'repositoryRef' }> }>
  | Readonly<{ role: 'rollback'; priorDeployment: z.infer<typeof priorHostedDeploymentSchema> }>
)) {
  const operands = { ...projectHostedDeploymentRoleAddressV1(input), actionOperationId: input.actionOperationId };
  return input.role === 'rollback' ? { role: input.role, operands: { ...operands, priorDeployment: input.priorDeployment } }
    : { role: input.role, operands: { ...operands, sourceIntent: input.sourceIntent, sourceMethod: 'gitIntegration' as const } };
}

const hostedPushApprovalScopeSchema = lazyZodSchema(() => z.strictObject({
  trigger: BrokerEventWorkflowTriggerV1Schema,
  repositoryId: DeploymentIdentifierV1Schema,
  targetArtifactId: DeploymentIdentifierV1Schema,
  credentialDigest: brokerDigestSchemaV1,
}));

export const DeploymentHostedDeployIntentInputV1Schema = lazyZodSchema(() => z.strictObject({
  serverId: DeploymentIdentifierV1Schema,
  environmentId: DeploymentIdentifierV1Schema,
  targetLinkId: DeploymentIdentifierV1Schema,
  hostedCredential: DeploymentHostedCredentialPinV1Schema,
  branch: z.optional(ScmBranchSourceRefSchema),
  commitSha: z.optional(ScmCommitOidSchema),
  reason: z.optional(z.string()),
  requestKey: z.optional(DeploymentIdentifierV1Schema),
  brokerReview: z.optional(PrivateBrokerDeploymentEffectReviewV1Schema),
  hostedReview: z.optional(hostedDeploymentReviewSchema),
  pushApproval: z.optional(hostedPushApprovalScopeSchema),
}));
export type DeploymentHostedDeployIntentInputV1 = z.infer<typeof DeploymentHostedDeployIntentInputV1Schema>;

export const DeploymentDeployActionInputV1Schema = lazyZodSchema(() => z.union([
  DeploymentDeployInputV1Schema, DeploymentDeployIntentInputV1Schema, DeploymentHostedDeployIntentInputV1Schema,
]));
export const DeploymentRollbackInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...DeploymentRuntimeContentCasV1Schema.shape,
  hostedCredential: z.optional(DeploymentHostedCredentialPinV1Schema),
  deploymentId: DeploymentIdentifierV1Schema.check(z.describe('Historical deployment receipt ID to roll back to, selected from deployments.receipts.list.')),
  restoreBackupId: z.optional(DeploymentIdentifierV1Schema.check(z.describe('Explicit backup ID to restore with this rollback; omit to roll back code only.'))),
}));
export const DeploymentRollbackIntentInputV1Schema = lazyZodSchema(() => z.strictObject({
  serverId: DeploymentRuntimeContentCasV1Schema.shape.serverId,
  environmentId: DeploymentRuntimeContentCasV1Schema.shape.environmentId,
  deploymentId: DeploymentRollbackInputV1Schema.shape.deploymentId,
  requestKey: z.optional(DeploymentRuntimeContentCasV1Schema.shape.requestKey),
  restoreBackupId: DeploymentRollbackInputV1Schema.shape.restoreBackupId,
}));
export const DeploymentHostedRollbackIntentInputV1Schema = lazyZodSchema(() => z.extend(
  z.pick(DeploymentHostedDeployIntentInputV1Schema, {
    serverId: true, environmentId: true, targetLinkId: true, hostedCredential: true, requestKey: true, brokerReview: true, hostedReview: true,
  }),
  { deploymentId: DeploymentRollbackInputV1Schema.shape.deploymentId },
));
export type DeploymentHostedRollbackIntentInputV1 = z.infer<typeof DeploymentHostedRollbackIntentInputV1Schema>;

export const DeploymentRollbackActionInputV1Schema = lazyZodSchema(() => z.union([
  DeploymentRollbackInputV1Schema, DeploymentRollbackIntentInputV1Schema, DeploymentHostedRollbackIntentInputV1Schema,
]));
/** The hosted credential pin selects Home placement. Home admits the target and credential. */
export function isPreparedHostedDeploymentActionV1(actionId: string, input: unknown): boolean {
  if (!input || typeof input !== 'object' || !('hostedCredential' in input)) return false;
  const schema = actionId === DEPLOYMENT_DEPLOY_ACTION_ID_V1 ? DeploymentDeployActionInputV1Schema
    : actionId === DEPLOYMENT_ROLLBACK_ACTION_ID_V1 ? DeploymentRollbackActionInputV1Schema : undefined;
  return input.hostedCredential !== undefined && schema?.safeParse(input).success === true;
}

export type DeploymentDeployInputV1 = z.infer<typeof DeploymentDeployInputV1Schema>;
export type DeploymentDeployActionInputV1 = z.infer<typeof DeploymentDeployActionInputV1Schema>;
export type DeploymentRollbackInputV1 = z.infer<typeof DeploymentRollbackInputV1Schema>;
export type DeploymentRollbackIntentInputV1 = z.infer<typeof DeploymentRollbackIntentInputV1Schema>;
export type DeploymentRollbackActionInputV1 = z.infer<typeof DeploymentRollbackActionInputV1Schema>;

/** The Stop press authorizes one retained deployment receipt. */
export const DeploymentHostedStopIntentV1Schema = lazyZodSchema(() => z.strictObject({
  originalOperationId: z.uuid(), expectedReceiptRevision: DeploymentRevisionV1Schema,
}));
