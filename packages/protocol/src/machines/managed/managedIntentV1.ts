import * as z from '../../zodRuntimePolicy.js';
import { lazyDefinition, lazyZodSchema } from '../../lazyZodSchema.js';
import * as actionOperations from '../../actions/operations/v1.js';
import { ManagedRefusalCodeV1Schema } from './providerFactsV1.js';
import * as managedMachine from './managedMachineV1.js';
import { ManagedCommittedIdleEvidenceV1Schema } from './actionsV1.js';
import { ActivityDecisionV1Schema } from './activityDecisionV1.js';
export { ActivityDecisionV1Schema, ManagedActivityReasonV1Schema, type ActivityDecisionV1, type ManagedActivityReasonV1 } from './activityDecisionV1.js';

const id = () => z.string().check(z.trim(), z.minLength(1));
const revision = () => z.int().check(z.gte(0));
// Sibling catalogs can inspect these fields before their cyclic owners finish.
const managedControllerSchema = lazyZodSchema(() => managedMachine.ManagedControllerV1Schema);
const actionOperationSchema = lazyZodSchema(() => actionOperations.ActionOperationGetV1RequestSchema);
const webhookDeliveryOriginSchema = lazyDefinition(() => z.strictObject({
  kind: z.literal('webhook-delivery'), deliveryId: id(), endpointId: id(),
}));

/** Reviewed installation replacement, admitted through the same managed row revision. */
export const DevcontainerRebuildIntentV1Schema = lazyDefinition(() => z.strictObject({
  managedMachineId: id(), expectedRevision: revision(), kind: z.literal('rebuild'), reviewedEffectDigest: id(),
}));
export type DevcontainerRebuildIntentV1 = Readonly<z.infer<typeof DevcontainerRebuildIntentV1Schema>>;

/** Immediate CAS and deferred idle intents have distinct, closed admission contracts. */
export const ManagedIntentInputSchema = lazyDefinition(() => z.discriminatedUnion('when', [
  z.strictObject({ homeId: id(), managedId: id(), when: z.literal('now'),
    expectedRevision: revision(), intent: z.enum(['start', 'stop', 'suspend', 'resume', 'delete']) }),
  z.strictObject({ homeId: id(), managedId: id(), when: z.literal('after-idle'),
    intent: z.enum(['stop', 'suspend', 'delete']), afterMs: z.optional(managedMachine.RetentionV1Schema.def.options[1].def.shape.afterMs) }),
]));

export const ManagedIntentResultSchema = lazyDefinition(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('accepted'), managedId: id(), intentRevision: revision(),
    // Immediate foreground work completes natively; deferred intent is retained
    // by its existing row owner. Neither invents an asynchronous Action operation.
    operation: z.optional(actionOperationSchema) }),
  z.strictObject({ kind: z.literal('conflict'), currentRevision: revision() }),
  z.strictObject({ kind: z.literal('refused'), code: ManagedRefusalCodeV1Schema }),
]));

export type ManagedIntentInput = Readonly<z.infer<typeof ManagedIntentInputSchema>>;
export type ManagedIntentResult = Readonly<z.infer<typeof ManagedIntentResultSchema>>;

export { MANAGED_ACTIVITY_READ_RPC_METHOD, MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD } from './actionIdsV1.js';

/** Exact retained-row correlation; requester authority comes from signed Machine ingress. */
export const ManagedActivityReadRequestV1Schema = lazyDefinition(() => z.strictObject({
  homeId: id(), managedId: id(), expectedRevision: revision(), controller: z.optional(managedControllerSchema),
}));
export const ManagedAdmissionDrainConfirmRequestV1Schema = lazyDefinition(() => z.strictObject({
  homeId: id(), managedId: id(), expectedRevision: revision(), controller: z.optional(managedControllerSchema),
  action: z.enum(['begin', 'resume']),
}));
/** Guest currentness signs the existing read or exact reversible drain request. */
export const ManagedActivityRpcRequestV1Schema = lazyDefinition(() => z.union([
  ManagedActivityReadRequestV1Schema, ManagedAdmissionDrainConfirmRequestV1Schema,
]));
export type ManagedActivityRpcRequestV1 = Readonly<z.infer<typeof ManagedActivityRpcRequestV1Schema>>;
export const ManagedActivityBridgeResultV1Schema = lazyDefinition(() => z.union([
  ActivityDecisionV1Schema,
  z.strictObject({ kind: z.literal('idle'), since: z.number().check(z.gte(0)),
    evidence: ManagedCommittedIdleEvidenceV1Schema }),
  z.strictObject({ kind: z.literal('refused'), code: z.enum([
    'admission_unavailable', 'intent_conflict', 'controller_unavailable',
  ]) }),
]));
export type ManagedActivityReadRequestV1 = Readonly<z.infer<typeof ManagedActivityReadRequestV1Schema>>;
export type ManagedAdmissionDrainConfirmRequestV1 = Readonly<z.infer<typeof ManagedAdmissionDrainConfirmRequestV1Schema>>;
export type ManagedActivityBridgeResultV1 = Readonly<z.infer<typeof ManagedActivityBridgeResultV1Schema>>;

/** A reference to accepted work, never prompt content or a native power approval. */
export const ManagedWakeTargetV1Schema = lazyDefinition(() => {
  const session = z.strictObject({ homeId: id(), sessionId: id() });
  return z.strictObject({
    homeId: id(), managedId: id(), enrolledMachineId: id(), expectedIntentRevision: revision(),
    controller: z.optional(managedControllerSchema),
    origin: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('session-input'), session, pendingRequestId: id(),
        requestedAt: z.int().check(z.gte(0)) }),
      z.strictObject({ kind: z.literal('finite-command'), actionRequestId: id() }),
      z.strictObject({ kind: z.literal('workflow-assignment'), runId: id(), revision: revision(),
        assignment: z.strictObject({ machineId: id() }) }),
      z.strictObject({ kind: z.literal('context-delivery'), session,
        delivery: z.strictObject({ runId: id(), revision: revision() }) }),
      webhookDeliveryOriginSchema,
      z.strictObject({ kind: z.literal('reply-handoff'), runId: id(), handoffId: id(), revision: revision() }),
    ]),
    reason: z.literal('admitted-work'),
  });
});
export type ManagedWakeTargetV1 = Readonly<z.infer<typeof ManagedWakeTargetV1Schema>>;

/** Canonical target union shared by Automations, Webhooks, and hosted runtime controllers. */
export const ExecutionTargetV1Schema = lazyDefinition(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('materializedMachine'), machineId: id() }),
  z.strictObject({ kind: z.literal('managedPreset'), homeId: id(), presetId: id(), controllerMachineId: z.optional(id()) }),
]));
export type ExecutionTargetV1 = Readonly<z.infer<typeof ExecutionTargetV1Schema>>;

export const ManagedPresetAcquisitionOriginV1Schema = lazyDefinition(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('automation-run'), runId: id(), revision: revision() }),
  webhookDeliveryOriginSchema,
]));
export type ManagedPresetAcquisitionOriginV1 = Readonly<z.infer<typeof ManagedPresetAcquisitionOriginV1Schema>>;

/** Admitted work waiting for a controller (daemon or hosted runtime_worker) to acquire a preset sandbox. */
export const ManagedPresetAcquisitionWakeV1Schema = lazyDefinition(() => {
  const shared = { homeId: id(), presetId: id(), revision: revision(), controller: managedControllerSchema,
    reason: z.literal('admitted-work') };
  return z.union([
    z.strictObject({ ...shared, runId: id(), runAccountId: id(), requestId: z.optional(id()),
      /** The Run's frozen Trigger context. An E2EE controller opens it to confirm the Preset a person chose. */
      definitionEnvelope: z.optional(z.string()),
      origin: z.optional(ManagedPresetAcquisitionOriginV1Schema) }),
    z.strictObject({ ...shared, requestId: id(), accountId: id(), origin: webhookDeliveryOriginSchema }),
  ]);
});
export type ManagedPresetAcquisitionWakeV1 = Readonly<z.infer<typeof ManagedPresetAcquisitionWakeV1Schema>>;

export function readManagedPresetAcquisitionRequestIdV1(wake: ManagedPresetAcquisitionWakeV1): string {
  return 'runId' in wake ? wake.runId : wake.requestId;
}

/** Unattended acquisition uses the controller's installed Account context. */
export function canManagedControllerAcquirePresetForRequesterV1(requesterAccountId: string, custodianAccountId: string): boolean {
  return requesterAccountId === custodianAccountId;
}

/** Existing accepted work is reread on reconnect; this is not a persisted wake queue. */
export const ManagedWakeTargetsReadRequestV1Schema = lazyDefinition(() => z.strictObject({
  homeId: id(), controller: managedControllerSchema,
}));
export const ManagedWakeTargetsReadResultV1Schema = lazyDefinition(() => z.strictObject({
  targets: z.array(ManagedWakeTargetV1Schema),
  presetAcquisitions: z.optional(z.array(ManagedPresetAcquisitionWakeV1Schema)),
}));
export type ManagedWakeTargetsReadRequestV1 = Readonly<z.infer<typeof ManagedWakeTargetsReadRequestV1Schema>>;
export type ManagedWakeTargetsReadResultV1 = Readonly<z.infer<typeof ManagedWakeTargetsReadResultV1Schema>>;
