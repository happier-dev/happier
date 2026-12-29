import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ManagedEnrollmentCorrelationV1Schema, ManagedEnrollmentFullCorrelationV1Schema } from './managed/actionsV1.js';
import { AccountArmedWorkflowGrantV1Schema, ArmedWorkflowRunFrozenInputsV1Schema, MachineAutomationRunSecretGrantV1Schema } from '../automations/automationApiV3.js';
import { HostedRestrictedRunGrantOriginV1Schema, HostedRestrictedRunGrantOriginV2Schema } from '../deployments/machineSecretGrantV1.js';
import { AccountPqEnrollmentBindingV1Schema } from '../crypto/accountPqEnrollment.js';
import { AccountPqCurrentBindingProofSchema } from '../crypto/accountPqCurrentBinding.js';
import { MachineInstallationBindingV2Schema, MachineInstallationBindingV3Schema, MachineInstallationKeySelfBindingV1Schema, MachineInstallationPublicFactsV1Schema } from './identity/machineInstallationBindingV1.js';
import { MachinePublishedMetadataV1Schema } from './machinePublishedContentV1.js';
import { TerminalConnectPairingContextV3Schema } from '../auth/terminalConnectLinkV4.js';
import { MANAGED_GUEST_MACHINE_ID_PREFIX } from './machineDisplayNames.js';

/** Guest-only enrollment input. Home receives these fields in the Machine content envelope. */
export const ManagedEnrollmentMachineMetadataV1Schema = lazyZodSchema(() => z.pick(MachinePublishedMetadataV1Schema, {
  rolesV1: true, isolationV1: true,
}));
export type ManagedEnrollmentMachineMetadataV1 = z.infer<typeof ManagedEnrollmentMachineMetadataV1Schema>;

const id = () => z.string().check(z.minLength(1));

/** Compose owns this native service; its accepted deployment owns enrollment admission. */
export const DeploymentAppEnrollmentCorrelationV1Schema = lazyZodSchema(() => z.strictObject({
  source: z.literal('deploymentApp'), homeId: id(), environmentId: id(), deploymentId: id(),
  actionOperationId: id(), controller: z.strictObject({ machineId: id(), installationId: id() }),
}));
export type DeploymentAppEnrollmentCorrelationV1 = z.infer<typeof DeploymentAppEnrollmentCorrelationV1Schema>;

export const DeploymentAppEnrollmentAdmissionInputV1Schema = lazyZodSchema(() => z.extend(DeploymentAppEnrollmentCorrelationV1Schema, {
  pairingPublicKey: z.optional(id()), existingMachineId: z.optional(id()),
}));

/** Public receipt provenance only; service identity stays in Account-mode Machine metadata. */
export const DeploymentAppMachineAssociationV1Schema = lazyZodSchema(() => z.strictObject({
  environmentId: id(), deploymentId: id(), targetLinkId: id(),
  controller: z.strictObject({ machineId: id(), installationId: id() }),
}));
export type DeploymentAppMachineAssociationV1 = z.infer<typeof DeploymentAppMachineAssociationV1Schema>;

/** The existing ordinary registration carrier accepts either source, without changing managed custody. */
export const MachineEnrollmentCorrelationV1Schema = lazyZodSchema(() => z.union([
  ManagedEnrollmentCorrelationV1Schema, DeploymentAppEnrollmentCorrelationV1Schema,
]));
export type MachineEnrollmentCorrelationV1 = z.infer<typeof MachineEnrollmentCorrelationV1Schema>;

export function isDeploymentAppEnrollmentCorrelationV1(
  value: MachineEnrollmentCorrelationV1,
): value is DeploymentAppEnrollmentCorrelationV1 {
  return 'source' in value && value.source === 'deploymentApp';
}

export const DeploymentAppEnrollmentAdmissionResultV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true), enrollment: DeploymentAppEnrollmentCorrelationV1Schema,
  enrollmentAccountId: id(), machineId: z.optional(id()),
}));

/** The approved Run's ciphertext and recipient proof travel on the existing private enrollment stdin. */
export const ManagedRestrictedRunDeliveryV1Schema = lazyZodSchema(() => z.strictObject({
  ...MachineAutomationRunSecretGrantV1Schema.shape,
  originProof: z.union([HostedRestrictedRunGrantOriginV1Schema, HostedRestrictedRunGrantOriginV2Schema]),
}));
const RestrictedRunEnrollmentBindingV1Schema = lazyZodSchema(() => z.strictObject({
  installationBinding: MachineInstallationBindingV2Schema,
  restrictedRunGrant: ManagedRestrictedRunDeliveryV1Schema,
}));
/** Private native registration handed to the guest by the provision broker. */
export const ManagedHostedRestrictedEnrollmentRegistrationV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('hosted'),
  installationBinding: MachineInstallationBindingV2Schema,
  privateProvisionTrust: z.optional(z.strictObject({ accountMlDsa65Pk: AccountPqEnrollmentBindingV1Schema.shape.mlDsa65Pk })),
  token: id(),
}));
export type ManagedHostedRestrictedEnrollmentRegistrationV1 = z.infer<typeof ManagedHostedRestrictedEnrollmentRegistrationV1Schema>;

export const ManagedRestrictedEnrollmentRegistrationV1Schema = lazyZodSchema(() => {
  const recipient = {
    managedId: id(), installationId: id(), token: id(),
    accountMlDsa65Pk: AccountPqEnrollmentBindingV1Schema.shape.mlDsa65Pk,
    accountXWingPk: AccountPqEnrollmentBindingV1Schema.shape.xWingDraft11Pk,
  };
  return z.union([
    z.strictObject({ ...recipient, installationBinding: MachineInstallationBindingV2Schema, restrictedRunGrant: ManagedRestrictedRunDeliveryV1Schema }),
    z.strictObject({ ...recipient, installationBinding: MachineInstallationBindingV3Schema, kind: z.literal('machine') }),
    ManagedHostedRestrictedEnrollmentRegistrationV1Schema,
  ]);
});
export type ManagedRestrictedEnrollmentRegistrationV1 = z.infer<typeof ManagedRestrictedEnrollmentRegistrationV1Schema>;

/** A plain Account has no signing key for an installation binding: Home issued this sign-in for exactly this computer, ordinary or Restricted. */
export const ManagedHostedPlainEnrollmentRegistrationV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('hosted-plain'), managedId: id(), machineId: id(), installationId: id(), installationEd25519Pk: id(), token: id(),
}));
export type ManagedHostedPlainEnrollmentRegistrationV1 = z.infer<typeof ManagedHostedPlainEnrollmentRegistrationV1Schema>;

/** Every registration a guest accepts on its private enrollment stdin. */
export const ManagedBootstrapRegistrationV1Schema = lazyZodSchema(() => z.union([
  ManagedRestrictedEnrollmentRegistrationV1Schema, ManagedHostedPlainEnrollmentRegistrationV1Schema,
]));
export type ManagedBootstrapRegistrationV1 = z.infer<typeof ManagedBootstrapRegistrationV1Schema>;

/** Bind the Account-signed guest Machine identity to the retained managed allocation. */
export function deriveManagedRestrictedMachineIdV1(input: Readonly<{
  homeId: string; accountId: string; managedId: string; installationId: string;
}>): string {
  const { homeId, accountId, managedId, installationId } = input;
  const digest = sha256(new TextEncoder().encode(JSON.stringify([homeId, accountId, managedId, installationId])));
  return `${MANAGED_GUEST_MACHINE_ID_PREFIX}${bytesToHex(digest)}`;
}

/** A signed controller requests enrollment context, then submits its installation binding and any Run grant. */
export const ManagedRestrictedEnrollmentActionV1Schema = lazyZodSchema(() => {
  const operation = { restrictedEnrollment: z.union([
    z.strictObject({ kind: z.literal('prepare') }),
    z.strictObject({ kind: z.literal('issue'), ...RestrictedRunEnrollmentBindingV1Schema.shape }),
    z.strictObject({ kind: z.literal('issue-machine'), installationBinding: MachineInstallationBindingV3Schema,
      /** Lets the person's own devices recognize this computer's keys. The new computer never holds the secret behind it. */
      installationKeySelfBindingV1: MachineInstallationKeySelfBindingV1Schema }),
    /** A plain Account's content is open to the Home, so nobody signs for this computer. */
    z.strictObject({ kind: z.literal('issue-machine-plain'), installation: MachineInstallationPublicFactsV1Schema }),
  ]) };
  return z.union([
    z.strictObject({ ...ManagedEnrollmentFullCorrelationV1Schema.shape, ...operation }),
    z.strictObject({ ...z.omit(ManagedEnrollmentFullCorrelationV1Schema, { resource: true }).shape, ...operation }),
  ]);
});
export const ManagedRestrictedEnrollmentContextV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ kind: z.literal('full') }),
  z.strictObject({ kind: z.literal('machine'), accountBinding: AccountPqCurrentBindingProofSchema }),
  z.strictObject({ kind: z.literal('machine-plain') }),
  z.strictObject({
    kind: z.literal('restricted'), grant: AccountArmedWorkflowGrantV1Schema, accountBinding: AccountPqCurrentBindingProofSchema,
    frozenInputs: ArmedWorkflowRunFrozenInputsV1Schema,
  }),
]));
export const ManagedRestrictedEnrollmentCredentialV1Schema = lazyZodSchema(() => z.strictObject({ token: id() }));

const terminalPairingIdentity = () => ({ publicKey: z.string(), machineId: id(), installationId: id() });

/** The selected controller relays the guest's ordinary pairing transcript to Home. */
export const ManagedScheduledPairingApprovalPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  ...terminalPairingIdentity(),
  pairing: z.strictObject({
    secretB64Url: TerminalConnectPairingContextV3Schema.shape.secretB64Url,
    createdAtMs: TerminalConnectPairingContextV3Schema.shape.createdAtMs,
    expiresAtMs: TerminalConnectPairingContextV3Schema.shape.expiresAtMs,
  }),
}));

/** Full controller pairing stays bound to one admitted guest enrollment. */
export const ManagedPairingApprovalActionV1Schema = lazyZodSchema(() => {
  const operation = { pairingApproval: z.union([z.strictObject({
    ...terminalPairingIdentity(), response: z.string(),
    responseKind: z.enum(['tokenOnly', 'dataKey', 'rotatedContent']), installationBinding: z.optional(z.unknown()),
  }), ManagedScheduledPairingApprovalPayloadV1Schema]) };
  return z.union([
    z.strictObject({ ...ManagedEnrollmentFullCorrelationV1Schema.shape, ...operation }),
    z.strictObject({ ...z.omit(ManagedEnrollmentFullCorrelationV1Schema, { resource: true }).shape, ...operation }),
  ]);
});
export type ManagedPairingApprovalActionV1 = z.infer<typeof ManagedPairingApprovalActionV1Schema>;
