import { createAnswerReadSchema, answerReader } from '../../json/storedReadSchema.js';
import { exactAnswerPart } from '../../json/storedReadSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1, MACHINE_RECIPIENT_ACCESS_CHANGE_KIND_V1 } from '../../changes/index.js';
import { computeCanonicalDomainSeparatedDigest } from '../../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import { MachineInstallationProofV1Schema, MachineInstallationProofPayloadV1Schema, signMachineInstallationProof, type MachineInstallationProofPayloadV1 } from '../identity/installationIdentity.js';
import { ManagedControllerCurrentnessV1Schema, ManagedCommittedIdleEvidenceV1Schema, ManagedNativeCredentialBindingV1Schema } from './actionsV1.js';
export { ManagedPolicyAdmissionOutputV1Schema } from './actionsV1.js';
import { ManagedPresetAcquisitionWakeV1Schema, ManagedWakeTargetV1Schema } from './managedIntentV1.js';
import { ManagedResourceV1Schema, ManagedNativeOperationReferenceV1Schema, type ManagedResourceV1, type ManagedNativeOperationReferenceV1 } from './providerFactsV1.js';
import { ManagedControllerV1Schema, ManagedMachineV1Schema, type ManagedControllerV1, type ManagedMachineV1 } from './managedMachineV1.js';
import { ExternalActionExecutionAuthorizationV1Schema, type ExternalActionExecutionAuthorizationV1 } from '../../actions/externalActionApi.js';
import { ActionOperationIdentifierV1Schema } from '../../actions/operations/identifierV1.js';
import { ManagedAdmissionPresetContentV1Schema } from './managedMachinePresetContentCarrierV1.js';

export { MANAGED_POLICY_PROOF_HEADER } from '../../actions/externalActionHttpTransportV1.js';
export const MANAGED_CONTROLLER_STOPPED_OBSERVATION_PATH_V1 = '/v1/machines/managed/controller/observe-stopped';
export const ManagedControllerStoppedObservationV1Schema = lazyZodSchema(() => z.strictObject({
  ...ManagedControllerCurrentnessV1Schema.shape,
  controller: ManagedControllerV1Schema,
  observedAt: z.number().check(z.int(), z.nonnegative()),
}));
export type ManagedControllerStoppedObservationV1 = z.infer<typeof ManagedControllerStoppedObservationV1Schema>;
export const ManagedControllerStoppedObservationOutputV1Schema = lazyZodSchema(() => z.strictObject({ observed: z.literal(true) }));
export const MANAGED_CONTROLLER_WORKSPACE_CLI_REPORT_PATH_V1 = '/v1/machines/managed/controller/report-workspace-cli';
export const ManagedControllerWorkspaceCliReportV1Schema = lazyZodSchema(() => z.strictObject({
  homeId: z.string().check(z.minLength(1)),
  managedId: z.string().check(z.minLength(1)),
  requesterAccountId: z.string().check(z.minLength(1)),
}));
export const ManagedControllerWorkspaceCliReportOutputV1Schema = lazyZodSchema(() => z.strictObject({ installed: z.literal(true) }));
/** Advisory Account policy invalidation; the signed census and native driver retain authority. */
export const ManagedMachinePolicyChangeHintV1Schema = lazyZodSchema(() => z.strictObject({
  managedMachinePolicy: z.literal(true),
  machineId: z.optional(z.string().check(z.minLength(1))),
  wakeMachineIds: z.optional(z.array(z.string().check(z.minLength(1)))),
  presetAcquisition: z.optional(z.literal(true)),
}));
export type ManagedMachinePolicyChangeHintV1 = z.infer<typeof ManagedMachinePolicyChangeHintV1Schema>;
const managedMachinePolicyHintAnswer = answerReader(ManagedMachinePolicyChangeHintV1Schema);

export function safeReadManagedMachinePolicyChangeHintV1(value: unknown) {
  return managedMachinePolicyHintAnswer.safeParse(value);
}

/**
 * Managed inventory invalidation from a committed change row.
 * True reopens the authority. False acknowledges a controller-only wake.
 */
export function readManagedMachineInventoryChangeV1(change: Readonly<{ kind: string; entityId: string; hint?: unknown }>): boolean | string | null {
  if (change.kind === MACHINE_RECIPIENT_ACCESS_CHANGE_KIND_V1) return true;
  if (change.kind !== 'account') return null;
  if (change.entityId === HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1) return true;
  const hint = change.hint;
  if (change.entityId === 'self' || hint === null || typeof hint !== 'object' || !('managedMachinePolicy' in hint)) return null;
  const parsed = safeReadManagedMachinePolicyChangeHintV1(hint);
  if (!parsed.success) return true;
  return parsed.data.presetAcquisition === true ? false : change.entityId;
}
/** Reserved Home-to-installed-controller preparation; it never carries Project input. */
export const MANAGED_FINITE_WAKE_RPC_METHOD = 'managed.wake.finite.v1';
export const ManagedFiniteWakeRequestV1Schema = lazyZodSchema(() => z.strictObject({
  target: ManagedWakeTargetV1Schema,
  actionOrigin: ExternalActionExecutionAuthorizationV1Schema,
  /** Observe the original admitted host receipt; omission of its id recovers a lost admission ACK. */
  observation: z.optional(z.strictObject({ operationId: z.optional(ActionOperationIdentifierV1Schema) })),
}).check(z.refine(value => value.target.origin.kind === 'finite-command'
  && value.target.origin.actionRequestId === value.actionOrigin.binding.requestId)));
/** A host-owned policy purpose, never an external caller's Action authority. */
export const ManagedPolicyPurposeV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('retention'), evidence: z.optional(ManagedCommittedIdleEvidenceV1Schema) }),
  z.strictObject({ kind: z.literal('accepted-input-start'), target: z.lazy(() => ManagedWakeTargetV1Schema) }),
  z.strictObject({ kind: z.literal('creation-cleanup') }),
]));
export type ManagedPolicyPurposeV1 = z.infer<typeof ManagedPolicyPurposeV1Schema>;
export const ManagedPolicyAdmissionInputV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ManagedControllerCurrentnessV1Schema, { controller: ManagedControllerV1Schema, purpose: ManagedPolicyPurposeV1Schema })));
export type ManagedPolicyAdmissionInputV1 = z.infer<typeof ManagedPolicyAdmissionInputV1Schema>;
const ManagedTargetRequesterV1Schema = lazyZodSchema(() => z.strictObject({
  requesterAccountId: z.string().check(z.minLength(1)),
  committedSessionId: z.optional(z.string().check(z.minLength(1))),
  committedRunId: z.optional(z.string().check(z.minLength(1))),
  includePresetContent: z.optional(z.literal(true)),
  /** Finite read-only locality probe of the requester's retained native resource. */
  repositoryPresence: z.optional(z.literal(true)),
}).check(z.refine(target => !target.committedRunId || !(target.committedSessionId || target.repositoryPresence))));
export type ManagedTargetRequesterV1 = z.infer<typeof ManagedTargetRequesterV1Schema>;
export const ManagedPolicyCensusInputV1Schema = lazyZodSchema(() => z.strictObject({
  homeId: z.string().check(z.minLength(1)), controller: ManagedControllerV1Schema, proof: MachineInstallationProofV1Schema,
  managedId: z.optional(z.string().check(z.minLength(1))), includeNativeCredentialBindings: z.optional(z.literal(true)),
  managedIds: z.optional(z.array(z.string().check(z.minLength(1))).check(z.minLength(1))),
  target: z.optional(ManagedTargetRequesterV1Schema),
}).check(z.refine(input => (!input.target || input.managedId !== undefined)
  && (!input.managedIds || !(input.managedId || input.target || input.includeNativeCredentialBindings)))));
// Optional response projection so either side can be upgraded independently.
export const MANAGED_PENDING_ACQUISITIONS_HEADER_V1 = 'x-happier-managed-pending-acquisitions';
export const ManagedPendingAcquisitionWakeV1Schema = lazyZodSchema(() => z.strictObject({
  homeId: z.string().check(z.minLength(1)),
  managedId: z.string().check(z.minLength(1)),
  controller: ManagedControllerV1Schema,
  expectedIntentRevision: z.int().check(z.gte(0)),
}));
export type ManagedPendingAcquisitionWakeV1 = z.infer<typeof ManagedPendingAcquisitionWakeV1Schema>;
export const ManagedPolicyCensusOutputV1Schema = lazyZodSchema(() => z.strictObject({
  machines: z.array(ManagedMachineV1Schema), targets: z.array(exactAnswerPart(ManagedWakeTargetV1Schema)),
  presetAcquisitions: z.optional(z.array(exactAnswerPart(ManagedPresetAcquisitionWakeV1Schema))),
  pendingAcquisitions: z.optional(z.array(ManagedPendingAcquisitionWakeV1Schema)),
  targetAdmitted: z.optional(z.boolean()),
  /** Home has proven a requester-bound, distinct retained native resource at this admission. */
  targetRepositoryCacheSafe: z.optional(z.boolean()),
  targetPresetContent: z.optional(exactAnswerPart(ManagedAdmissionPresetContentV1Schema)),
  /** Private current-set read requested only by a consuming native controller. */
  nativeCredentialPolicies: z.optional(z.array(exactAnswerPart(z.strictObject({ managedId: z.string().check(z.minLength(1)),
    bindings: z.array(ManagedNativeCredentialBindingV1Schema), desiredBindingKeys: z.array(z.string().check(z.minLength(1))),
  })))),
  /** Home's current policy admission owns these pending effects; intent equality is not provenance. */
  retentionContinuations: z.optional(z.array(exactAnswerPart(z.strictObject({
    managedId: z.string().check(z.minLength(1)), requestId: z.string().check(z.minLength(1)),
  })))),
}));
export const ManagedPresetRunBindInputV1Schema = lazyZodSchema(() => z.strictObject({
  homeId: z.string().check(z.minLength(1)),
  controller: ManagedControllerV1Schema,
  proof: MachineInstallationProofV1Schema,
  runId: z.string().check(z.minLength(1)),
  managedId: z.string().check(z.minLength(1)),
  enrolledMachineId: z.string().check(z.minLength(1)),
}));
export type ManagedPresetRunBindInputV1 = z.infer<typeof ManagedPresetRunBindInputV1Schema>;
export const ManagedPresetRunBindOutputV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  bound: z.boolean(),
  alreadyBound: z.optional(z.boolean()),
})));
export type ManagedPresetRunBindOutputV1 = z.infer<typeof ManagedPresetRunBindOutputV1Schema>;
export function createManagedPolicyCensusProofV1(input: Readonly<{ homeId: string; controller: ManagedControllerV1; custodianAccountId: string; privateKey: string | Uint8Array }>) {
  return signMachineInstallationProof({ payload: { version: 1, machineId: input.controller.machineId, installationId: input.controller.installationId,
    accountId: input.custodianAccountId, managedPolicyCensus: { homeId: input.homeId } }, privateKey: input.privateKey });
}
const ManagedPolicyProofPurposeV1Schema = lazyZodSchema(() => z.union([
  ManagedPolicyPurposeV1Schema,
  z.strictObject({ kind: z.literal('target-power-observation') }),
  z.strictObject({ kind: z.literal('workspace-cli-installed') }),
]));
export type ManagedPolicyProofPurposeV1 = z.infer<typeof ManagedPolicyProofPurposeV1Schema>;

export const ManagedPolicyProofV1Schema: z.ZodMiniObject<{
  payload: typeof MachineInstallationProofPayloadV1Schema;
  purpose: typeof ManagedPolicyProofPurposeV1Schema;
  proof: typeof MachineInstallationProofV1Schema;
  actionOrigin: z.ZodMiniOptional<typeof ExternalActionExecutionAuthorizationV1Schema>;
}, z.core.$strict> = lazyZodSchema(() => z.strictObject({
  payload: MachineInstallationProofPayloadV1Schema, purpose: ManagedPolicyProofPurposeV1Schema, proof: MachineInstallationProofV1Schema,
  actionOrigin: z.optional(ExternalActionExecutionAuthorizationV1Schema),
}));
export type ManagedPolicyProofV1 = z.infer<typeof ManagedPolicyProofV1Schema>;

/** Digests are signature inputs for exact native identity, purpose and HTTP bytes, not new persisted state. */
export function managedPolicyDigestV1(kind: 'resource' | 'purpose' | 'body', value: unknown): string {
  return computeCanonicalDomainSeparatedDigest(`happier-managed-policy-${kind}-v1`, [createCanonicalJsonSigningInput(value)]);
}
/** The installed signer binds the causal request too; it cannot be swapped between native phases. */
export function managedPolicyPurposeDigestV1(purpose: ManagedPolicyProofPurposeV1, actionOrigin?: ExternalActionExecutionAuthorizationV1): string {
  return managedPolicyDigestV1('purpose', actionOrigin ? { purpose, actionOrigin } : purpose);
}

/** Cancel has already committed immediate Delete, and an allocation still needs settlement. */
export function isManagedCreationCleanupV1(machine: Pick<ManagedMachineV1, 'creationState' | 'desired' | 'desiredWhen' | 'archivedAt' | 'allocation'>): boolean {
  return machine.creationState === 'canceled' && machine.desired === 'delete' && machine.desiredWhen === 'now'
    && machine.archivedAt === undefined && (machine.allocation === 'bound' || machine.allocation === 'may-exist');
}

export function createManagedPolicyProofV1(input: Readonly<{
  correlation: Omit<ManagedPolicyAdmissionInputV1, 'purpose'>; purpose: ManagedPolicyProofPurposeV1;
  custodianAccountId: string; path: string; body: unknown; privateKey: string | Uint8Array;
  actionOrigin?: ExternalActionExecutionAuthorizationV1;
}> & (Readonly<{ resource: ManagedResourceV1; nativeOperation?: never }>
  | Readonly<{ resource?: never; nativeOperation: ManagedNativeOperationReferenceV1 }>
  | Readonly<{ resource?: never; nativeOperation?: never }>)): ManagedPolicyProofV1 {
  const purpose = ManagedPolicyProofPurposeV1Schema.parse(input.purpose);
  const correlation = z.extend(ManagedControllerCurrentnessV1Schema, { controller: ManagedControllerV1Schema }).parse(input.correlation);
  const actionOrigin = input.actionOrigin === undefined ? undefined : ExternalActionExecutionAuthorizationV1Schema.parse(input.actionOrigin);
  const nativeTarget = input.resource !== undefined ? ManagedResourceV1Schema.parse(input.resource)
    : input.nativeOperation !== undefined ? ManagedNativeOperationReferenceV1Schema.parse(input.nativeOperation) : null;
  if (input.nativeOperation !== undefined && purpose.kind !== 'creation-cleanup' && purpose.kind !== 'target-power-observation') {
    throw new Error('This managed policy proof requires a bound native resource or a sealed preset.');
  }
  const payload: MachineInstallationProofPayloadV1 = { version: 1,
    machineId: correlation.controller.machineId, installationId: correlation.controller.installationId,
    accountId: input.custodianAccountId, managedPolicy: {
      ...correlation, purpose: purpose.kind, resourceDigest: managedPolicyDigestV1('resource', nativeTarget),
      purposeDigest: managedPolicyPurposeDigestV1(purpose, actionOrigin), method: 'POST', path: input.path,
      bodyDigest: managedPolicyDigestV1('body', input.body),
    },
  };
  return { payload, purpose, ...(actionOrigin ? { actionOrigin } : {}), proof: signMachineInstallationProof({ payload, privateKey: input.privateKey }) };
}
export function encodeManagedPolicyProofV1(value: ManagedPolicyProofV1): string {
  return encodeBase64(new TextEncoder().encode(createCanonicalJsonSigningInput(ManagedPolicyProofV1Schema.parse(value))), 'base64url');
}
export function decodeManagedPolicyProofV1(value: string): ManagedPolicyProofV1 | undefined {
  try {
    const decoded = ManagedPolicyProofV1Schema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decodeBase64(value, 'base64url'))));
    return encodeManagedPolicyProofV1(decoded) === value ? decoded : undefined;
  } catch { return undefined; }
}
