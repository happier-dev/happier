import { MachineInstallationBindingV1Schema, MachineInstallationPublicFactsV1Schema } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { HostedComputeRenewalRefusalSchema } from '@/app/sandboxes/homeComputeProviderStorage';
import { BrokerRentalScheduledDeliveryV1Schema } from '@happier-dev/protocol/broker/brokerRentalScheduledDeliveryV1';
import { ManagedMachinePresetStoredContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { PrivateProvisionBrokerArmV1Schema, PrivateProvisionBrokerOperationReceiptV1Schema } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { ManagedAcquireStartV1Schema, readManagedAcquireRunStartV1, type ManagedAcquireRunStartV1 } from '@happier-dev/protocol/machines/managed/agentStartV1';
import { decodeMachineStoredContent, withMachineContentSelect } from '@/storage/sessionMachineStoredContent';
import { getDbProviderFromEnv } from '@/storage/prisma';
import type { ManagedMachinePresetV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { isHostedBootstrapLoginRetirement, isStoredOpaquePresetMachine } from './managedMachineProjection';
import { withManagedWakeAvailabilityInTx } from './managedWakeAvailability';
import { resolvePluginLocalizedStringV2Text } from "@happier-dev/protocol/plugins/contributions/publicTypes";
import { readManagedController, readManagedAdmissionState, projectManagedMachine, readStoredOpaquePresetLaunch, storeOpaquePresetLaunch } from './managedMachineProjection';
import { MANAGED_CONTROLLER_UPDATE_ACTION_ID_V1, MANAGED_DELETE_ACTION_ID_V1, MANAGED_REBUILD_ACTION_ID_V1, MANAGED_RESIZE_ACTION_ID_V1, isManagedResizeActionIdV1, isManagedPowerOrDeleteActionIdV1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { isManagedMachineDeleteUnstartedV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
export { readManagedBrokerRental, readManagedController, readManagedAdmissionState, projectManagedMachine, readStoredOpaquePresetLaunch, storeOpaquePresetLaunch } from './managedMachineProjection';
import type { Prisma } from "@prisma/client";
import type { ExternalActionAuthorizationRefusalPhase } from '@happier-dev/protocol/actions/externalActionHttpError';
import * as z from "zod/mini";
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { ManagedCreationScopeRetentionV1Schema, ManagedHostedLifecycleV1Schema, createManagedMachineV1Schema, RetainedManagedLaunchSnapshotV1Schema, type ManagedMachineV1, type ValidatedLaunchSnapshotV1, type RetainedManagedLaunchSnapshotV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ManagedAdmissionComputeInputV1Schema, ManagedAdmissionPresetContentV1Schema, ManagedControllerCurrentnessV1Schema, ManagedControlAdmissionInputV1Schema, isManagedPresetAcquireInputV1, type ManagedControllerCurrentnessV1, type ManagedAdmissionInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { MachineSetupV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';
import { ManagedMachinePresetLaunchNameOverrideV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { ManagedBrokerRentalAnswerV1Schema, ManagedForegroundPairingV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ManagedNativeResourceIdentityCommitmentV1Schema } from '@happier-dev/protocol/machines/managed/nativeResourceIdentityCommitmentV1';
import { ExternalActionRetainedWorkflowRootV1Schema } from '@happier-dev/protocol/actions/externalActionEncryption';
import { ManagedPolicyAdmissionInputV1Schema, type ManagedMachinePolicyChangeHintV1 } from '@happier-dev/protocol/machines/managed/managedPolicyV1';
import { SupportedNativeIntentSchema, ManagedResourceV1Schema, ManagedGuestPlatformV1Schema, type ManagedResourceV1, type SupportedNativeIntent, type ManagedRefusalCodeV1Schema } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { deriveManagedDevcontainerChildProjectionV1, type DevcontainerChildProjectionV1, managedDevcontainerChildProjectionsEqualV1 } from '@happier-dev/protocol/machines/managed/devcontainerV1';
import { resolvePluginActionConnectedAccountUseRequestsV2, type PluginActionConnectedAccountUseRequestV2 } from "@happier-dev/protocol/plugins/manifest/v2";
import { MachineProvisionerContributionV1Schema, type MachineProvisionerContributionV1 } from "@happier-dev/protocol/plugins/contributions/machineProvisioners";
import { PluginJsonValueV2Schema, type PluginJsonSchemaV2 } from "@happier-dev/protocol/plugins/contributions/jsonSchema";
import { createPluginJsonSchemaZodValueAdapter } from "@happier-dev/protocol/plugins/actions/json-schema-validation";
import { pluginJsonValuesEqual } from "@happier-dev/protocol/plugins/actions/protocol-composable-schema";
import { acquireAccountChangePublicationLocksInTx, assertAccountChangePublicationAudienceInTx, beforeAccountChangePublication, markAccountsChanged } from "@/app/changes/markAccountChanged";
import type { AccountAdmissionIntent } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { resolveCurrentMachinesRecipientAccountIdsInTx, resolveMachineAccessForActorsInTx } from "@/app/machines/machineAccess";
import { readCurrentServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { projectMachineInstallationRecipient } from '@/app/machines/installationProof';
import { classifyMachineAvailabilityState } from "@/app/machines/machineStateGuards";
import { isMachineOperationSupportedForRequester, type MachineOperationRequesterContext } from '@/app/machines/machineOperationSupport';
import { resolveCurrentClaimablePluginMachineMaterializationsTx } from "@/app/plugins/availability/claimableMaterializations";
import { currentPluginDeclarationKeyV1, resolveCurrentPluginDeclarationsTx, type CurrentPluginDeclarationV1 } from "@/app/plugins/availability/currentDeclaration";
import { HomeComputerFundingV1Schema } from "@happier-dev/protocol/machines/managed/homeComputeV1";
import { afterTx, inTx, TransactionReplayRequiredError, type ResolvedTransactionResult, type Tx } from "@/storage/inTx";
import { buildUpdateMachineUpdate, eventRouter } from '@/app/events/eventRouter';
import { randomKeyNaked } from '@/utils/keys/randomKeyNaked';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { ManagedMachineEnrollmentIdentityV1Schema, SubmittedNativeEffectV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ManagedControllerAccessV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { encodeBase64 } from 'privacy-kit';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { ManagedConfigurationFactsV1ReadSchema } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';
import type { ManagedControllerV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { MachineInstallationKeySelfBindingV1Schema } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { GuestCliIdentityV1Schema } from '@happier-dev/protocol/features/payload/capabilities/guestCliIdentityV1';
import { resolveEffectiveMachineAccessForMachinesInTx } from '@/app/machines/machineAccess';
import { resolveManagedMachineRole, resolveManagedMachineRoles, type ManagedMachineRoles } from './managedRole';
import type { MachineAccessRoleV1 } from '@happier-dev/protocol/machines/machineAccessV1';
export { resolveManagedMachineRole } from './managedRole';
import { readMachineAudienceAccountIdsForMachinesInTx } from '@/app/machines/machineRecipientWork';
import { serializeManagedMachineRef, serializeManagedInputRuntime, serializeManagedRentalWakeOwner } from '@/app/machines/machineSerialization';

export type StoredManagedMachine = Prisma.ManagedMachineGetPayload<Record<string, never>>;

/** Only submitted or bound allocations can require native cleanup. */
export function hasPossibleManagedNativeResource(row: Pick<StoredManagedMachine, 'allocation'>): boolean {
    return row.allocation !== 'unsubmitted' && row.allocation !== 'confirmed-absent';
}

/** Acquire the role facts once; the custodian needs no read. */
export async function resolveManagedMachineRolesInTx(tx: Tx, row: Pick<StoredManagedMachine, 'custodianAccountId' | 'controllerMachineId' | 'enrolledMachineId'>, actorAccountId: string): Promise<ManagedMachineRoles> {
    if (row.custodianAccountId === actorAccountId) return resolveManagedMachineRoles(row, actorAccountId);
    const access = await resolveEffectiveMachineAccessForMachinesInTx(tx, {
        machineIds: [row.controllerMachineId, row.enrolledMachineId].filter((id): id is string => id !== null), accountIds: [actorAccountId],
    });
    return resolveManagedMachineRoles(row, actorAccountId,
        row.controllerMachineId ? access.get(row.controllerMachineId)?.get(actorAccountId) ?? null : null,
        row.enrolledMachineId ? access.get(row.enrolledMachineId)?.get(actorAccountId) ?? null : null);
}

export async function resolveManagedMachineRoleInTx(tx: Tx, row: Pick<StoredManagedMachine, 'custodianAccountId' | 'controllerMachineId' | 'enrolledMachineId'>, actorAccountId: string) {
    return (await resolveManagedMachineRolesInTx(tx, row, actorAccountId)).resourceRole;
}

/** The invoking host admitted this person's descriptor; it is not a server plugin declaration. */
export function readManagedReviewedDeclaration(facts: unknown): ManagedDeclaration | null {
    const parsed = ManagedConfigurationFactsV1ReadSchema.safeParse(facts);
    if (!parsed.success || !parsed.data.provisioner) return null;
    return { ...parsed.data.provisioner, provisioner: parsed.data.provisioner, accountAcquire: true,
        retention: parsed.data.retentionCapabilities, acquireCredentialRequests: [] };
}
/** Every read that offers a managing computer takes both of its keys. */
export const MANAGED_CONTROLLER_ACCESS_SELECT = {
    kind: true, accountId: true, installationId: true, installationPublicKey: true, revokedAt: true, replacedByMachineId: true,
    installationXWingPublicKey: true, installationXWingKeySignature: true,
} as const;
/** Public installation carrier only; its containing preset/resource owns caller admission. */
export function projectManagedControllerAccess(controller: Pick<Parameters<typeof projectMachineInstallationRecipient>[0],
    'installationXWingPublicKey' | 'installationXWingKeySignature'> & Readonly<{
    kind: string; accountId: string; installationId: string | null; installationPublicKey: Uint8Array | null;
    revokedAt: Date | null; replacedByMachineId: string | null;
}> | null | undefined, expected: Readonly<{ installationId: string }>) {
    if (!controller || controller.kind !== 'persistent' || classifyMachineAvailabilityState(controller) !== 'available'
        || controller.installationId !== expected.installationId || !controller.installationPublicKey) return null;
    const recipient = projectMachineInstallationRecipient({
        installationXWingPublicKey: controller.installationXWingPublicKey,
        installationXWingKeySignature: controller.installationXWingKeySignature,
    });
    const parsed = ManagedControllerAccessV1Schema.safeParse({ custodian: { accountId: controller.accountId },
        installationPublicKey: encodeBase64(new Uint8Array(controller.installationPublicKey), 'base64url').replace(/=+$/u, ''),
        ...(recipient ? { recipient } : {}) });
    return parsed.success ? parsed.data : null;
}
export type ManagedDeclaration = Pick<MachineProvisionerContributionV1, "resourceKind" | "actions" | "schemaVersion" | "launchSchema" | "resourceSchema" | "billing" | "retention" | "reconciliation" | "credentialPurposeRequirements" | "nativeCredentialDelivery"> & Readonly<{
    acquireCredentialRequests: readonly PluginActionConnectedAccountUseRequestV2[];
    provisioner: MachineProvisionerContributionV1;
    accountAcquire: boolean;
}>;
export function createManagedMachineDeclaredSchema(launch: PluginJsonSchemaV2, native: PluginJsonSchemaV2, nativeOperation?: PluginJsonSchemaV2) {
    return createManagedMachineV1Schema(createPluginJsonSchemaZodValueAdapter(launch), createPluginJsonSchemaZodValueAdapter(native),
        nativeOperation ? createPluginJsonSchemaZodValueAdapter(nativeOperation) : undefined);
}
/** Validate incoming native values by declaration; other retained values stay opaque. */
export function createManagedMachineRetainedSchema(native: PluginJsonSchemaV2 | undefined, nativeOperation?: PluginJsonSchemaV2) {
    return createManagedMachineV1Schema(RetainedManagedLaunchSnapshotV1Schema.shape.choices,
        native ? createPluginJsonSchemaZodValueAdapter(native) : PluginJsonValueV2Schema,
        nativeOperation ? createPluginJsonSchemaZodValueAdapter(nativeOperation) : undefined);
}
export function readManagedLaunchSnapshot(value: unknown): RetainedManagedLaunchSnapshotV1 {
    return createStoredReadSchema(RetainedManagedLaunchSnapshotV1Schema).parse(value);
}
export class ManagedMachineError extends Error {
    /** `authorizationRefusal` names the signed-proof check that refused, for the reply and its log. */
    constructor(readonly code: z.infer<typeof ManagedRefusalCodeV1Schema>,
        readonly authorizationRefusal?: ExternalActionAuthorizationRefusalPhase) {
        super(code);
    }
}

/** A controller report reached Home without the native schema required to settle it. */
export class ManagedControllerDeclarationError extends Error {
    constructor(readonly code: import('@happier-dev/protocol/machines/managed/actionsV1').ManagedControllerDeclarationRefusalCodeV1) {
        super(code);
    }
}

/** Exact raw-row CAS retains unknown stored members rather than the read projection. */
export function readManagedJsonEqualityOperand(value: unknown): Prisma.InputJsonValue {
    const parsed = StrictJsonValueSchema.safeParse(value);
    if (!parsed.success || parsed.data === null) throw new ManagedMachineError("request_conflict");
    return parsed.data;
}

const StoredManagedOpaquePresetComputeInputSchema = z.omit(ManagedAdmissionComputeInputV1Schema.def.options[1], {
    presetContentOverride: true, keepReady: true,
});
const StoredManagedComputeInputSchema = z.union([
    z.extend(z.omit(ManagedAdmissionComputeInputV1Schema.def.options[0], { enrollmentIdentity: true }), {
        enrollmentIdentity: z.optional(ManagedMachineEnrollmentIdentityV1Schema),
    }),
    // Preset identity is private sealed content, not retained Home input.
    z.extend(StoredManagedOpaquePresetComputeInputSchema, {
        enrollmentIdentity: z.optional(ManagedMachineEnrollmentIdentityV1Schema),
        reviewedFacts: z.optional(ManagedConfigurationFactsV1ReadSchema),
    }),
]);
/** The form a person signed, the due time it was admitted for, and what the Broker answered. */
export const StoredPrivateProvisionBrokerSchema = z.strictObject({
    arm: PrivateProvisionBrokerArmV1Schema,
    scheduledFor: z.number().check(z.int(), z.nonnegative()),
    receipt: PrivateProvisionBrokerOperationReceiptV1Schema,
    renewalRefusal: z.optional(HostedComputeRenewalRefusalSchema),
});
export type PrivateProvisionRenewalRefusal = NonNullable<z.infer<typeof StoredPrivateProvisionBrokerSchema>['renewalRefusal']>;

const ManagedControllerPairingBindingSchema = z.strictObject({
    requestId: z.string().check(z.minLength(1)),
    terminalAuthRequestId: z.string().check(z.minLength(1)),
    machineId: z.string().check(z.minLength(1)),
    installationId: z.string().check(z.minLength(1)),
    publicKeyHex: z.string().check(z.minLength(1)),
    approvingControllerMachineId: z.string().check(z.minLength(1)),
    approvingControllerInstallationId: z.string().check(z.minLength(1)),
    approvingSignInId: z.string().check(z.minLength(1)),
});
const ManagedForegroundPairingBindingSchema = z.extend(
    z.partial(ManagedForegroundPairingV1Schema, { sealedPairing: true }),
    { kind: z.literal('foreground') },
);
const ManagedPairingBindingSchema = z.union([ManagedControllerPairingBindingSchema, ManagedForegroundPairingBindingSchema]);
export type ManagedPairingBinding = z.infer<typeof ManagedPairingBindingSchema>;

const BrokerRentalEnrollmentTiming = {
    signInId: z.string().check(z.minLength(1)),
    expiresAt: z.int().check(z.positive()),
};
const StoredBrokerRentalEnrollmentSchema = z.union([
    z.strictObject({ ...BrokerRentalEnrollmentTiming, installationBinding: MachineInstallationBindingV1Schema }),
    z.strictObject({
        ...BrokerRentalEnrollmentTiming,
        installation: z.strictObject({ ...MachineInstallationPublicFactsV1Schema.shape, machineId: z.string().check(z.minLength(1)) }),
    }),
]);

const StoredManagedAdmissionSchema = z.strictObject({
    scheduledBrokerRental: z.optional(BrokerRentalScheduledDeliveryV1Schema),
    brokerRentalAnswer: z.optional(ManagedBrokerRentalAnswerV1Schema),
    brokerRentalEnrollment: z.optional(StoredBrokerRentalEnrollmentSchema),
    privateProvisionBroker: z.optional(z.extend(StoredPrivateProvisionBrokerSchema, {
        receipt: z.optional(PrivateProvisionBrokerOperationReceiptV1Schema),
    })),
    managedPairingBinding: z.optional(ManagedPairingBindingSchema),
    /** The person pressed Start in the App, so their own controller may pair without asking again. */
    controllerFullEnrollment: z.optional(z.literal(true)),
    /** The controller's seal over a Restricted computer's own keys, kept for its registration. */
    restrictedKeySelfBinding: z.optional(z.strictObject({
        machineId: z.string().check(z.minLength(1)),
        installationId: z.string().check(z.minLength(1)),
        seal: MachineInstallationKeySelfBindingV1Schema,
    })),
    guestCli: z.optional(GuestCliIdentityV1Schema),
    /** Home-selected declaration when acquisition has no reviewed snapshot. */
    acquireProvisioner: z.optional(z.strictObject({ provisioner: MachineProvisionerContributionV1Schema, accountAcquire: z.boolean() })),
    acquisitionMode: z.optional(z.literal('resource-bound')),
    workspaceAttachment: z.optional(ManagedGuestPlatformV1Schema),
    reuseIdle: z.optional(z.literal(true)),
    resourceBoundSessionEnded: z.optional(z.literal(true)),
    bootstrapInstalled: z.optional(z.literal(true)),
    /** This direct Run owns the computer even when its end effect is Keep. */
    workflowRunId: z.optional(z.string().check(z.minLength(1))),
    creationScopeRetention: z.optional(ManagedCreationScopeRetentionV1Schema),
    hostedLifecycle: z.optional(ManagedHostedLifecycleV1Schema),
    enrollmentAccountId: z.optional(z.string().check(z.minLength(1))),
    /** Signed same-controller equality proof for a sealed preset resource; absent old rows cannot reuse clones. */
    resourceIdentityCommitment: z.optional(ManagedNativeResourceIdentityCommitmentV1Schema),
    requestEnvelopeDigest: z.optional(z.string().check(z.minLength(1))),
    /** First admitted opaque name override, retained only until the controller snapshots it into launch content. */
    presetContentOverride: z.optional(ManagedMachinePresetLaunchNameOverrideV1Schema),
    computeInput: z.optional(StoredManagedComputeInputSchema),
    continuation: z.optional(z.nullable(z.strictObject({ requestEnvelopeDigest: z.string().check(z.minLength(1)),
        workflowRoot: z.optional(ExternalActionRetainedWorkflowRootV1Schema) }))),
    machineSetup: z.optional(z.strictObject({ requestEnvelopeDigest: z.string().check(z.minLength(1)) })),
    currentAdmission: z.optional(z.discriminatedUnion("kind", [
        z.strictObject({ kind: z.literal("control"), request: ManagedControlAdmissionInputV1Schema,
            /** Who asked, for the Home's record of what was done; older requests name nobody. */
            actorAccountId: z.optional(z.string().check(z.minLength(1))),
            rebuildSettled: z.optional(z.literal(true)), resizeSettled: z.optional(z.literal(true)),
            resizeProvisioner: z.optional(MachineProvisionerContributionV1Schema) }),
        z.strictObject({ kind: z.literal("policy"), request: ManagedPolicyAdmissionInputV1Schema,
            wakeSettled: z.optional(z.literal(true)) }),
    ])),
    submittedEffect: z.optional(z.strictObject({ ...ManagedControllerCurrentnessV1Schema.shape, intent: SupportedNativeIntentSchema,
        reviewedEffectDigest: SubmittedNativeEffectV1Schema.def.shape.reviewedEffectDigest })),
    replacementEnrollment: z.optional(z.strictObject({ machineId: z.string().check(z.minLength(1)) })),
    /** Server-sealed per-copy DEK with which the Home stops, starts, keeps and deletes this encrypted computer. Nothing else may use it. */
    hostedTeardownCopyDataKeySealed: z.optional(z.string().check(z.minLength(1))),
    /** Server-sealed key of the connected account this encrypted computer was made with. Only `openMadeComputerCredentialInTx` opens it. */
    hostedWakeCredentialSealed: z.optional(z.string().check(z.minLength(1))),
    homeFunding: z.optional(HomeComputerFundingV1Schema),
    /** The creation hold already moved once after a definite provider refusal. */
    homeProviderFallbackUsed: z.optional(z.literal(true)),
    /** What the Home's own provider made for `homeFunding`. The sealed content can't name it, so the person's App reads it here. */
    homeResource: z.optional(ManagedResourceV1Schema),
    /** A person pressed for this computer and Home makes it. While `pending`, the Session or Run it starts first waits here;
     * a Run stays beside its failure. */
    homeCreation: z.optional(z.strictObject({ pending: z.optional(z.literal(true)), agentStart: z.optional(StrictJsonValueSchema),
        errorCode: z.optional(z.string().check(z.minLength(1))) })),
    /** Why the Home gave up the last Start. It counts only while `intentRevision` is the row's own, so any later power change ends it. */
    refusedStart: z.optional(z.strictObject({ errorCode: z.string().check(z.minLength(1)), intentRevision: z.number().check(z.int()) })),
});
const StoredManagedAdmissionReadSchema = createStoredReadSchema(StoredManagedAdmissionSchema);
export type StoredManagedAdmission = z.infer<typeof StoredManagedAdmissionSchema>;

/** The Run a stored Start names. It stays beside a failure, so that the person still reads which Run it was. */
export function readHeldRunStart(start: unknown): ManagedAcquireRunStartV1 | undefined {
    return start === undefined ? undefined : readManagedAcquireRunStartV1(ManagedAcquireStartV1Schema.safeParse(start).data);
}

/** Erases the per-copy key of an encrypted computer, and its provider key beside it, in the same write as a terminal cleanup record. */
export function withoutHostedTeardownCopyDataKey(admitted: StoredManagedAdmission): StoredManagedAdmission {
    if (admitted.hostedTeardownCopyDataKeySealed === undefined) return admitted;
    const { hostedTeardownCopyDataKeySealed: _erased, hostedWakeCredentialSealed: _erasedCredential, ...retained } = admitted;
    return retained;
}

/** Installation completion is retained in the existing admission, independently of Setup. */
export function markManagedBootstrapInstalled(admittedInput: unknown) {
    return { ...readManagedAdmissionState(admittedInput), bootstrapInstalled: true as const };
}

/** Migration has already carried legacy private compute facts into the sealed body. */
export function projectManagedPresetAdmissionForOpaqueStorage(value: unknown,
    content: ManagedMachinePresetV1['content']) {
    const admitted = readManagedAdmissionState(value);
    const current = admitted.currentAdmission;
    const currentAdmission = current?.kind === 'control' && current.request.action === MANAGED_RESIZE_ACTION_ID_V1
        ? { kind: 'control' as const, resizeSettled: true as const,
            request: ManagedControlAdmissionInputV1Schema.parse({ ...current.request, input: {
                homeId: current.request.input.homeId, managedId: current.request.input.managedId,
                presetContentOverride: { content },
            } }) }
        : current;
    return { ...admitted, ...(currentAdmission ? { currentAdmission } : {}),
        ...(admitted.computeInput === undefined ? {} : {
            computeInput: createStoredReadSchema(StoredManagedOpaquePresetComputeInputSchema).parse(admitted.computeInput),
        }) };
}


/** The row launch envelope is the sole persisted source of opaque preset content. */
export function readManagedOpaquePresetContent(row: Pick<StoredManagedMachine, 'presetId' | 'launch'>) {
    if (!isStoredOpaquePresetMachine(row)) throw new ManagedMachineError('request_conflict');
    const { content, recipients } = readStoredOpaquePresetLaunch(row.launch);
    return ManagedAdmissionPresetContentV1Schema.parse({ content, recipients });
}

/** Home can't read a sealed preset; its keyholder decides instead. */
function readPlainPresetContent(row: Pick<StoredManagedMachine, 'presetId' | 'launch'>) {
    const content = ManagedMachinePresetStoredContentV1Schema.safeParse(readManagedOpaquePresetContent(row).content);
    return content.data?.t === 'plain' ? content.data.v : undefined;
}

/** How a computer made from a readable preset was set up. */
export function readPlainPresetEnrollmentIdentity(row: Pick<StoredManagedMachine, 'presetId' | 'launch'>) {
    return isStoredOpaquePresetMachine(row) ? readPlainPresetContent(row)?.enrollmentIdentity : undefined;
}

/** What a computer was made with, or undefined where only the preset's keyholder can read it. */
export function readManagedLaunchReadableByHome(row: Pick<StoredManagedMachine, 'presetId' | 'launch'>): RetainedManagedLaunchSnapshotV1 | undefined {
    if (!isStoredOpaquePresetMachine(row)) return readManagedLaunchSnapshot(row.launch);
    const launch = readPlainPresetContent(row)?.launch;
    return launch && readManagedLaunchSnapshot(launch);
}

/** The row's active admitted action owns any private content override and its settlement. */
export function readManagedOpaquePresetContentOverride(row: Pick<StoredManagedMachine, 'presetId' | 'launch' | 'admittedInput'>) {
    if (!isStoredOpaquePresetMachine(row)) return undefined;
    const admitted = readManagedAdmissionState(row.admittedInput);
    if (admitted.presetContentOverride) return admitted.presetContentOverride;
    const current = admitted.currentAdmission;
    if (current?.kind !== 'control' || !isManagedResizeActionIdV1(current.request.action) || current.resizeSettled) return undefined;
    const input = current.request.input;
    return 'presetContentOverride' in input ? input.presetContentOverride : undefined;
}

/** Plain controllerless setup lives in the row's canonical reviewed facts. */
export function projectManagedOneOffSetupIdentity(input: NonNullable<StoredManagedAdmission['computeInput']>): NonNullable<StoredManagedAdmission['computeInput']> {
    if (input.selection.kind !== 'one-off' || input.selection.controller || input.reviewedFacts?.setup === undefined) return input;
    const { setup: _setup, ...reviewedFacts } = input.reviewedFacts;
    return { ...input, reviewedFacts };
}

/** Optional replacement content is carried separately from the admitted request identity. */
export function projectManagedAcquisitionComputeInput(input: ManagedAdmissionInputV1['input']): NonNullable<StoredManagedAdmission['computeInput']> {
    if (!isManagedPresetAcquireInputV1(input)) return projectManagedOneOffSetupIdentity(input);
    // A replay returns the first retained ciphertext even when a retry carries another one.
    const { presetContentOverride: _override, keepReady: _admissionOnly, ...computeInput } = input;
    return computeInput;
}

export function projectManagedAcquisitionComputeIdentity(input: NonNullable<StoredManagedAdmission['computeInput']>) {
    const computeInput = projectManagedOneOffSetupIdentity(input);
    if (!('oneOffSetupContent' in computeInput) || computeInput.oneOffSetupContent === undefined) return computeInput;
    // The guest uses the first retained recipe. A newly sealed copy has the same replay identity.
    return { ...computeInput, oneOffSetupContent: true };
}

export function readManagedAcquisitionIdentity(value: unknown) {
    // Request correlation is a new admission boundary. Normalize retained
    // additive fields here so they cannot turn a legitimate replay into a conflict.
    const parsed = StoredManagedAdmissionReadSchema.safeParse(value);
    if (!parsed.success) throw new ManagedMachineError('request_conflict');
    const { computeInput, continuation, acquisitionMode, reuseIdle } = parsed.data;
    // Historical preset requests retained private review facts separately. The
    // signed request digest binds those bytes; replay identity is structural.
    return { computeInput: computeInput?.selection.kind === 'preset'
        ? createStoredReadSchema(StoredManagedOpaquePresetComputeInputSchema).parse(computeInput)
        : computeInput && projectManagedAcquisitionComputeIdentity(computeInput), continuation, ...(acquisitionMode ? { acquisitionMode } : {}), ...(reuseIdle ? { reuseIdle } : {}) };
}

/** A pending pre-review one-off cannot resume enrollment under an inferred identity. */
export function requireReviewedManagedOneOffEnrollment(row: Pick<StoredManagedMachine, 'admittedInput' | 'enrolledMachineId'>): void {
    if (row.enrolledMachineId !== null) return;
    const computeInput = readManagedAdmissionState(row.admittedInput).computeInput;
    if (computeInput?.selection.kind === 'one-off' && !computeInput.enrollmentIdentity) {
        throw new ManagedMachineError('enrollment_identity_review_required');
    }
}

/** New admission binds the authenticated requester; only historical absence retains custody. */
export function readManagedEnrollmentAccountId(row: Pick<StoredManagedMachine, 'admittedInput' | 'custodianAccountId'>): string {
    return readManagedAdmissionState(row.admittedInput).enrollmentAccountId ?? row.custodianAccountId;
}
export function readManagedCurrentRequestId(row: Pick<StoredManagedMachine, "admittedInput" | "admittedActionRequestId">): string {
    return readManagedAdmissionState(row.admittedInput).currentAdmission?.request.requestId ?? row.admittedActionRequestId;
}

/** Only the current, bound Rebuild can own a replacement's terminal pairing. */
export function readManagedSettledRebuildRequestId(row: Pick<StoredManagedMachine, 'admittedInput'>): string | undefined {
    const current = readManagedAdmissionState(row.admittedInput).currentAdmission;
    return current?.kind === 'control' && current.request.action === MANAGED_REBUILD_ACTION_ID_V1 && current.rebuildSettled
        ? current.request.requestId : undefined;
}

/** The managing computer finishes an immediate Delete already admitted by Home. */
export function isAcceptedManagedDelete(row: StoredManagedMachine): boolean {
    if (row.controllerMachineId === null || row.creationState !== 'active' || row.archivedAt !== null
        || row.desired !== 'delete' || row.desiredWhen !== 'now') return false;
    const { currentAdmission: current, submittedEffect } = readManagedAdmissionState(row.admittedInput);
    if (current?.kind === 'policy') return current.request.purpose.kind === 'retention'
        && row.intentRevision === current.request.expectedIntentRevision + 1;
    if (current?.request.action === MANAGED_DELETE_ACTION_ID_V1) return current.request.input.when === 'now';
    if (current?.request.action !== MANAGED_CONTROLLER_UPDATE_ACTION_ID_V1
        || !current.request.input.controller || !hasBoundManagedLifecycle(row)) return false;
    // Move keeps the pending Delete and its exact target. Older submissions keep their original custody.
    if (submittedEffect) return submittedEffect.intent === 'delete' && submittedEffect.requestId === current.request.requestId
        && submittedEffect.expectedIntentRevision === row.intentRevision;
    return row.nativeOperationRef === null && isManagedMachineDeleteUnstartedV1(projectManagedMachine(row));
}

/** Observing native truth can retire custody before the same admitted command reports. */
export function readManagedIntentReportAuthority(row: StoredManagedMachine,
    report: ManagedControllerCurrentnessV1): StoredManagedAdmission['submittedEffect'] {
    const admitted = readManagedAdmissionState(row.admittedInput);
    let authority = admitted.submittedEffect;
    if (!authority) {
        const admission = admitted.currentAdmission;
        if (!admission) return;
        let intent: SupportedNativeIntent;
        if (admission.kind === 'control') {
            const request = admission.request;
            if (!isManagedPowerOrDeleteActionIdV1(request.action) || !('intent' in request.input)) return;
            intent = request.input.intent;
        } else {
            const desired = SupportedNativeIntentSchema.safeParse(row.desired);
            if (!desired.success) return;
            intent = desired.data;
        }
        // Replacement identity has separate settlement semantics.
        if (intent === 'rebuild') return;
        authority = { homeId: row.homeId, managedId: row.id, expectedIntentRevision: row.intentRevision,
            requestId: admission.request.requestId, intent,
            controller: readManagedController(row) ?? (admission.kind === 'policy' ? admission.request.controller : undefined) };
    }
    return authority.homeId === report.homeId && authority.managedId === report.managedId
        && authority.expectedIntentRevision === report.expectedIntentRevision && authority.requestId === report.requestId
        && sameManagedInput(authority.controller, report.controller) ? authority : undefined;
}

/** Finite resize follow-ups consume this admitted request, not current intent or policy. */
export async function requireActiveManagedResizeInTx(tx: Tx, input: Readonly<{ homeId: string; managedId: string; requestId: string }>) {
    const row = await readManagedMachineInTx(tx, input);
    const admission = readManagedAdmissionState(row.admittedInput).currentAdmission;
    if (admission?.kind !== 'control' || !isManagedResizeActionIdV1(admission.request.action)
        || admission.request.requestId !== input.requestId) throw new ManagedMachineError('request_conflict');
    return row;
}

/** Retained jobs keep their Home routing identity without re-admitting controller availability. */
export async function requireManagedHomeInTx(tx: Tx, homeId: string): Promise<void> {
    if (await readCurrentServerIdentityId(process.env, tx) !== homeId) throw new ManagedMachineError("permission_denied");
}

/** Fresh admission checks the selected controller's lifecycle. */
export async function requireManagedControllerInTx(tx: Tx, input: Readonly<{
    homeId: string; custodianAccountId: string; controller?: { machineId: string; installationId: string };
}>, projection?: ManagedProjectionFacts): Promise<ManagedProjectionController | undefined> {
    await requireManagedHomeInTx(tx, input.homeId);
    if (!input.controller) return;
    const machine = projection ? projection.controllers.get(input.controller.machineId)
        : await tx.machine.findUnique({ where: { id: input.controller.machineId }, select: withMachineContentSelect(MANAGED_PROJECTION_CONTROLLER_SELECT) }).then(decodeMachineStoredContent);
    return requireManagedControllerFromFacts(input, machine);
}

/** The same installation/custody decision for a controller captured in a set read. */
export function requireManagedControllerFromFacts<T extends ManagedControllerFacts>(input: Readonly<{
    custodianAccountId: string; controller?: { machineId: string; installationId: string };
}>, machine: T | null | undefined): T | undefined {
    if (!input.controller) return;
    if (!machine || machine.accountId !== input.custodianAccountId) throw new ManagedMachineError("permission_denied");
    if (classifyMachineAvailabilityState(machine) !== "available" || machine.installationId !== input.controller.installationId) {
        throw new ManagedMachineError("controller_retired");
    }
    return machine;
}

/** Consume the incumbent current declaration/materialization owners, never a provider registry. */
export async function resolveManagedDeclarationInTx(tx: Tx, input: Readonly<{
    homeId: string; custodianAccountId: string; controller?: { machineId: string; installationId: string };
    provider: ValidatedLaunchSnapshotV1["provider"];
    reviewedFacts?: unknown;
}>, options: Readonly<{ retainedInstallation?: boolean; declarationBodies?: ManagedDeclarationBodies }> = {}): Promise<ManagedDeclaration | null> {
    if (!input.controller) return readManagedReviewedDeclaration(input.reviewedFacts);
    return (await readManagedProjectionFactsInTx(tx, [input], options)).declarationFor(input);
}

function readRetainedManagedRowDeclaration(row: StoredManagedMachine): ManagedDeclaration | null {
    const admitted = readManagedAdmissionState(row.admittedInput).acquireProvisioner;
    return admitted
        ? { ...admitted.provisioner, ...admitted, acquireCredentialRequests: [] }
        : readManagedReviewedDeclaration(row.reviewedFacts);
}

/** A management role alone cannot start or stop a provider resource. */
export function hasManagedProviderPowerAction(row: StoredManagedMachine): boolean {
    return !!readRetainedManagedRowDeclaration(row)?.actions.power;
}

/** An admitted row keeps its native schema across controller publication changes. */
export async function resolveManagedRowDeclarationInTx(tx: Tx, row: StoredManagedMachine, declarationBodies?: ManagedDeclarationBodies) {
    // Preset declaration lives in the opaque content envelope. The server
    // retains routing/lifecycle facts only; a keyholding daemon resolves it.
    if (isStoredOpaquePresetMachine(row)) return null;
    const retained = readRetainedManagedRowDeclaration(row);
    if (retained) return retained;
    // Older unreviewed rows can still read their exact retained installation.
    return resolveManagedDeclarationInTx(tx, { homeId: row.homeId, custodianAccountId: row.custodianAccountId,
        controller: readManagedController(row), provider: readManagedLaunchSnapshot(row.launch).provider, reviewedFacts: row.reviewedFacts },
        { retainedInstallation: true, declarationBodies });
}

/** A strong publication fence reuses these bodies through the declaration owner's identity check. */
export type ManagedDeclarationBodies = ReadonlyMap<string, CurrentPluginDeclarationV1>;

function managedDeclarationBodyKey(accountId: string, declarationKey: string): string {
    return JSON.stringify([accountId, declarationKey]);
}

/** Legacy unreviewed enrollment reads its immutable schema before registration's exclusive fence. */
export async function readManagedRowDeclarationBodiesInTx(tx: Tx, row: StoredManagedMachine): Promise<ManagedDeclarationBodies> {
    if (isStoredOpaquePresetMachine(row) || readRetainedManagedRowDeclaration(row)) return new Map();
    return (await readManagedProjectionFactsInTx(tx, [{ homeId: row.homeId, custodianAccountId: row.custodianAccountId,
        controller: readManagedController(row), provider: readManagedLaunchSnapshot(row.launch).provider }],
        { retainedInstallation: true })).declarationBodies;
}

type ManagedProjectionInput = Readonly<{
    homeId: string; custodianAccountId?: string;
    controller?: Readonly<{ machineId: string; installationId: string }>;
    provider: ValidatedLaunchSnapshotV1['provider'];
}>;
const MANAGED_PROJECTION_CONTROLLER_SELECT = {
    id: true, accountId: true, kind: true, installationId: true, installationPublicKey: true, active: true, accessClass: true,
    revokedAt: true, replacedByMachineId: true, account: { select: { status: true } },
} as const;
export type ManagedProjectionController = Prisma.MachineGetPayload<{ select: typeof MANAGED_PROJECTION_CONTROLLER_SELECT }>;
/** Custody and availability never depend on the installation's access class. */
export type ManagedControllerFacts = Omit<ManagedProjectionController, 'accessClass'>;
export interface ManagedProjectionFacts {
    controllers: ReadonlyMap<string, ManagedProjectionController>;
    declarationBodies: ManagedDeclarationBodies;
    declarationFor(input: ManagedProjectionInput): ManagedDeclaration | null;
}

/** Admitted facts live only for this projection; every new request reads current authority. */
export async function readManagedProjectionFactsInTx(tx: Tx, inputs: readonly ManagedProjectionInput[],
    options: Readonly<{ retainedInstallation?: boolean; declarationBodies?: ManagedDeclarationBodies }> = {}): Promise<ManagedProjectionFacts> {
    inputs = inputs.filter((input): input is ManagedProjectionInput & { controller: ManagedControllerV1 } => input.controller !== undefined);
    const controllers = new Map<string, ManagedProjectionController>();
    // Exact controller IDs plus Prisma's nested Account and pagination bindings.
    for (const ids of portableQueryChunks({ values: [...new Set(inputs.flatMap(input => input.controller ? [input.controller.machineId] : []))], bindingsPerValue: 1, fixedBindings: 2 })) {
        for (const controller of await tx.machine.findMany({ where: { id: { in: [...ids] } }, select: withMachineContentSelect(MANAGED_PROJECTION_CONTROLLER_SELECT) }).then(decodeMachineStoredContent)) {
            controllers.set(controller.id, controller);
        }
    }
    const keyOf = (input: ManagedProjectionInput) => JSON.stringify([input.homeId,
        input.custodianAccountId ?? controllers.get(input.controller!.machineId)?.accountId,
        input.controller!.machineId, input.controller!.installationId, input.provider.pluginId, input.provider.localId]);
    const distinct = [...new Map(inputs.map(input => [keyOf(input), input])).values()];
    const groups = new Map<string, { accountId: string; homeId: string; inputs: ManagedProjectionInput[] }>();
    for (const input of distinct) {
        const accountId = input.custodianAccountId ?? controllers.get(input.controller!.machineId)?.accountId;
        if (!accountId) continue;
        const key = JSON.stringify([accountId, input.homeId]);
        const group = groups.get(key) ?? { accountId, homeId: input.homeId, inputs: [] };
        group.inputs.push(input);
        groups.set(key, group);
    }
    const declarations = new Map<string, ManagedDeclaration | null>();
    const declarationBodies = new Map<string, CurrentPluginDeclarationV1>();
    for (const group of groups.values()) {
        const occurrences = await resolveCurrentClaimablePluginMachineMaterializationsTx({ tx,
            accountId: group.accountId, serverIdentityId: group.homeId, retainedInstallation: options.retainedInstallation,
            targets: group.inputs.map(input => ({ machineId: input.controller!.machineId,
                machineInstallationId: input.controller!.installationId, pluginId: input.provider.pluginId })),
        });
        const current = await resolveCurrentPluginDeclarationsTx({ tx, accountId: group.accountId,
            refs: occurrences.flatMap(occurrence => {
                const ref = { pluginId: occurrence.pluginId, version: occurrence.version,
                    machineId: occurrence.machineId,
                    // Availability admitted these occurrences against the current controller installation above.
                    machineInstallationId: controllers.get(occurrence.machineId)!.installationId! };
                const admittedDeclaration = options.declarationBodies?.get(managedDeclarationBodyKey(group.accountId,
                    currentPluginDeclarationKeyV1(ref.pluginId, ref.version, ref.machineId, ref.machineInstallationId)));
                // A prepared admission never falls back to loading a new body under the fence.
                if (options.declarationBodies && !admittedDeclaration) return [];
                return [{ ...ref, ...(admittedDeclaration ? { admittedDeclaration } : {}) }];
            }) });
        for (const [key, declaration] of current) {
            declarationBodies.set(managedDeclarationBodyKey(group.accountId, key), declaration);
        }
        const byProvider = new Map<string, typeof occurrences[number][]>();
        for (const occurrence of occurrences) {
            const key = JSON.stringify([occurrence.machineId, occurrence.pluginId]);
            const selected = byProvider.get(key) ?? [];
            selected.push(occurrence);
            byProvider.set(key, selected);
        }
        for (const input of group.inputs) {
            let admitted: ManagedDeclaration | null = null;
            for (const occurrence of byProvider.get(JSON.stringify([input.controller!.machineId, input.provider.pluginId])) ?? []) {
                // A retained old installation must not inherit the current schema.
                if (controllers.get(input.controller!.machineId)?.installationId !== input.controller!.installationId) continue;
                const declaration = current.get(currentPluginDeclarationKeyV1(occurrence.pluginId, occurrence.version,
                    input.controller!.machineId, input.controller!.installationId));
                const contribution = declaration?.manifest.contributes?.machineProvisioners?.find(entry => entry.id === input.provider.localId);
                if (!contribution || !declaration) continue;
                const acquireCredentialRequests = resolvePluginActionConnectedAccountUseRequestsV2(declaration.manifest, contribution.actions.acquire);
                if (acquireCredentialRequests) {
                    const acquire = declaration.manifest.contributes?.actions?.find(action => action.id === contribution.actions.acquire);
                    admitted = { ...contribution, acquireCredentialRequests, provisioner: contribution,
                        accountAcquire: acquire?.execution.target === 'account' };
                    break;
                }
            }
            declarations.set(keyOf(input), admitted);
        }
    }
    return { controllers, declarationBodies, declarationFor: input => input.controller ? declarations.get(keyOf(input)) ?? null : null };
}

export async function readManagedMachineInTx(tx: Tx, input: Readonly<{ homeId: string; managedId: string }>): Promise<StoredManagedMachine> {
    const row = await tx.managedMachine.findFirst({ where: { id: input.managedId, homeId: input.homeId } });
    if (!row) throw new ManagedMachineError("managed_not_found");
    return row;
}

/** Hold the retained creation through settlement or the admission of its Session or Run. */
export async function lockManagedCreationResourceInTx(tx: Tx, id: string): Promise<void> {
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    if (provider === 'sqlite') {
        await tx.$executeRawUnsafe('UPDATE "ManagedMachine" SET "id" = "id" WHERE "id" = ?', id);
    } else {
        await tx.$queryRawUnsafe(provider === 'mysql'
            ? 'SELECT `id` FROM `ManagedMachine` WHERE `id` = ? FOR UPDATE'
            : 'SELECT "id" FROM "ManagedMachine" WHERE "id" = $1 FOR UPDATE', id);
    }
}

/** Reuse publication's ordered locks; an expanded audience restarts the owning transaction. */
async function fenceManagedMachinePublicationInTx<T extends ManagedPublicationAudience>(
    tx: Tx, read: () => Promise<T>, intent: AccountAdmissionIntent = 'content',
): Promise<T> {
    const captured = await read();
    await acquireAccountChangePublicationLocksInTx(tx, captured.accountIds, {
        includeSingleAccount: true, intent: captured.accountFenceIntent ?? intent,
    });
    const current = await read();
    const locked = new Set(captured.accountIds);
    if (current.accountIds.some(accountId => !locked.has(accountId))) {
        throw new TransactionReplayRequiredError('transaction-account-audience-changed');
    }
    beforeAccountChangePublication(tx, captured.accountIds, async () => {
        assertAccountChangePublicationAudienceInTx(tx, (await read()).accountIds);
    });
    return current;
}

/**
 * ReadCommitted writers share the ordered Account publication fence. Discover
 * the audience afresh on each attempt, then recheck it before authority/domain
 * reads; growth replays instead of extending an acquired lock set out of order.
 */
type ManagedPublicationTarget = Readonly<{ homeId: string; managedId: string; nextControllerMachineId?: string }>
    | Readonly<{ controllerMachineId?: string }>;
type ManagedPublicationAudience = Readonly<{ accountIds: readonly string[]; accountFenceIntent?: 'exclusive' }>;
type ReadManagedAdditionalPublicationAudience = (tx: Tx, row: StoredManagedMachine) => Promise<ManagedPublicationAudience>;

/** Without a managing computer, changes go to the custodian. */
function managedCustodianPublicationAccountIds(row: Pick<StoredManagedMachine, 'controllerMachineId' | 'custodianAccountId'>): string[] {
    return row.controllerMachineId === null ? [row.custodianAccountId] : [];
}

/** The same pure census serves managed endpoints and ordinary enrollment before Machine writes. */
export async function readManagedMachinePublicationAudienceInTx(tx: Tx, target: ManagedPublicationTarget,
    additionalMachineIds: readonly string[] = []): Promise<readonly string[]> {
    return (await readManagedMachinePublicationInTx(tx, target, additionalMachineIds)).accountIds;
}

async function readManagedMachinePublicationInTx(tx: Tx, target: ManagedPublicationTarget,
    additionalMachineIds: readonly string[], readAdditionalAudienceInTx?: ReadManagedAdditionalPublicationAudience): Promise<ManagedPublicationAudience> {
    let machineIds: string[];
    let rowAccountIds: readonly string[] = [];
    let additionalAudience: ManagedPublicationAudience | undefined;
    if (!('managedId' in target)) machineIds = target.controllerMachineId ? [target.controllerMachineId] : [];
    else {
        const row = await readManagedMachineInTx(tx, target);
        rowAccountIds = [readManagedEnrollmentAccountId(row), ...managedCustodianPublicationAccountIds(row)];
        machineIds = [row.controllerMachineId, row.enrolledMachineId, target.nextControllerMachineId]
            .filter((id): id is string => typeof id === 'string');
        additionalAudience = await readAdditionalAudienceInTx?.(tx, row);
    }
    const uniqueMachineIds = [...new Set([...machineIds, ...additionalMachineIds])];
    const audiences = uniqueMachineIds.length > 0
        ? await resolveCurrentMachinesRecipientAccountIdsInTx(tx, uniqueMachineIds)
        : new Map<string, string[]>();
    return {
        accountIds: [...new Set([
            ...uniqueMachineIds.flatMap(machineId => audiences.get(machineId) ?? []),
            ...rowAccountIds,
            ...(additionalAudience?.accountIds ?? []),
        ])],
        accountFenceIntent: additionalAudience?.accountFenceIntent,
    };
}

export async function acquireManagedMachinePublicationAccountsInTx(tx: Tx, target: ManagedPublicationTarget,
    admission?: Readonly<{ intent?: AccountAdmissionIntent; additionalAccountIds?: readonly string[]; additionalMachineIds?: readonly string[];
        readAdditionalAudienceInTx?: ReadManagedAdditionalPublicationAudience }>,
): Promise<void> {
    await fenceManagedMachinePublicationInTx(tx, async () => {
        const audience = await readManagedMachinePublicationInTx(tx, target, admission?.additionalMachineIds ?? [],
            admission?.readAdditionalAudienceInTx);
        return { ...audience, accountIds: [...audience.accountIds, ...(admission?.additionalAccountIds ?? [])] };
    }, admission?.intent);
}

export async function inManagedMachinePublicationTx<T>(
    target: ManagedPublicationTarget,
    write: (tx: Tx) => Promise<T>,
    admission?: Readonly<{ intent: AccountAdmissionIntent; additionalAccountIds?: readonly string[]; transactionClass?: string;
        readAdditionalAudienceInTx?: ReadManagedAdditionalPublicationAudience; isolationLevel?: 'Serializable' }>,
): Promise<ResolvedTransactionResult<T>> {
    return inTx(async tx => {
        await acquireManagedMachinePublicationAccountsInTx(tx, target, admission);
        return write(tx);
    }, { transactionClass: admission?.transactionClass, isolationLevel: admission?.isolationLevel });
}

export async function recordManagedBrokerRentalAnswer(input: Readonly<{
    homeId: string; requestId: string; accountId: string; answer: ReturnType<typeof ManagedBrokerRentalAnswerV1Schema.parse>;
}>) {
    const { homeId, requestId, accountId, answer } = input;
    await inManagedMachinePublicationTx({ homeId, managedId: answer.managedId }, async tx => {
        const row = await tx.managedMachine.findUnique({ where: { homeId_admittedActionRequestId: {
            homeId, admittedActionRequestId: requestId,
        } } });
        if (!row || row.id !== answer.managedId || row.custodianAccountId !== accountId) throw new ManagedMachineError('request_conflict');
        const admitted = readManagedAdmissionState(row.admittedInput);
        if (admitted.brokerRentalAnswer) {
            if (!sameManagedInput(admitted.brokerRentalAnswer, answer)) throw new ManagedMachineError('request_conflict');
            return;
        }
        const updated = await tx.managedMachine.updateMany({
            where: { id: row.id, intentRevision: row.intentRevision, desired: 'start', allocation: 'unsubmitted',
                creationState: 'active', archivedAt: null, admittedInput: { equals: readManagedJsonEqualityOperand(row.admittedInput) } },
            data: { allocation: 'bound', admittedInput: { ...admitted, brokerRentalAnswer: answer } },
        });
        if (updated.count !== 1) throw new ManagedMachineError('request_conflict');
        await invalidateManagedMachineInTx(tx, row);
    }, { intent: 'serializing', transactionClass: 'managed-machine-broker-rental-answer' });
}

/** The existing unique enrollment association is the ordinary Machine fact owner. */
export async function readMachineDevcontainerChildInTx(tx: Tx, machineId: string): Promise<DevcontainerChildProjectionV1 | null> {
    return (await readMachineDevcontainerChildrenInTx(tx, [machineId])).get(machineId) ?? null;
}

const CURRENT_MACHINE_MANAGED_ENROLLMENT_SELECT = {
    id: true,
    homeId: true,
    custodianAccountId: true,
    controllerMachineId: true,
    enrolledMachineId: true,
    admittedInput: true,
    creationState: true,
    allocation: true,
    archivedAt: true,
    resource: true,
} as const satisfies Prisma.ManagedMachineSelect;
type CurrentMachineManagedEnrollmentRow = Prisma.ManagedMachineGetPayload<{
    select: typeof CURRENT_MACHINE_MANAGED_ENROLLMENT_SELECT;
}>;

/** Fleet projections use the same current-enrollment authority as point reads. */
export async function readMachineDevcontainerChildrenInTx(
    tx: Tx,
    machineIds: readonly string[],
    preloadedByEnrolledMachineId?: ReadonlyMap<string, CurrentMachineManagedEnrollmentRow>,
): Promise<ReadonlyMap<string, DevcontainerChildProjectionV1 | null>> {
    const rows = await readCurrentMachineManagedEnrollmentsInTx(tx, machineIds, preloadedByEnrolledMachineId);
    return new Map([...rows].map(([machineId, row]) => [machineId, readStoredManagedDevcontainerChild(row)]));
}

/** Openings already hold the enrollment association and its Machine in this snapshot. */
export async function projectMachineDevcontainerChildrenInTx(tx: Tx, machines: readonly Readonly<
    Pick<Prisma.MachineGetPayload<Record<string, never>>, 'id' | 'accountId' | 'revokedAt' | 'replacedByMachineId'>
    & { managedResource: CurrentMachineManagedEnrollmentRow | null }
>[]): Promise<ReadonlyMap<string, DevcontainerChildProjectionV1 | null>> {
    const enrolled = machines.filter(machine => machine.managedResource !== null);
    if (enrolled.length === 0) return new Map();
    const homeId = await readCurrentServerIdentityId(process.env, tx);
    const result = new Map<string, DevcontainerChildProjectionV1 | null>();
    for (const machine of enrolled) {
        const row = machine.managedResource;
        if (row && isCurrentMachineManagedEnrollment(row, machine, homeId)) {
            result.set(machine.id, readStoredManagedDevcontainerChild(row));
        }
    }
    return result;
}

async function readCurrentMachineManagedEnrollmentsInTx(
    tx: Tx,
    machineIds: readonly string[],
    preloadedByEnrolledMachineId?: ReadonlyMap<string, CurrentMachineManagedEnrollmentRow>,
): Promise<ReadonlyMap<string, CurrentMachineManagedEnrollmentRow>> {
    const result = new Map<string, CurrentMachineManagedEnrollmentRow>();
    if (machineIds.length === 0) return result;
    const rows: CurrentMachineManagedEnrollmentRow[] = [];
    const missingMachineIds: string[] = [];
    for (const machineId of new Set(machineIds)) {
        const preloaded = preloadedByEnrolledMachineId?.get(machineId);
        if (preloaded && preloaded.enrolledMachineId === machineId) {
            rows.push(preloaded);
        } else {
            missingMachineIds.push(machineId);
        }
    }
    for (const ids of portableQueryChunks({ values: missingMachineIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        rows.push(...await tx.managedMachine.findMany({
            where: { enrolledMachineId: { in: [...ids] } },
            select: CURRENT_MACHINE_MANAGED_ENROLLMENT_SELECT,
        }));
    }
    if (rows.length === 0) return result;
    const homeId = await readCurrentServerIdentityId(process.env, tx);
    const byId = new Map<string, Pick<Prisma.MachineGetPayload<Record<string, never>>, 'id' | 'accountId' | 'revokedAt' | 'replacedByMachineId'>>();
    for (const ids of portableQueryChunks({
        values: rows.flatMap(row => row.enrolledMachineId ? [row.enrolledMachineId] : []), bindingsPerValue: 1, fixedBindings: 1,
    })) {
        const machines = await tx.machine.findMany({ where: { id: { in: [...ids] } },
            select: { id: true, accountId: true, revokedAt: true, replacedByMachineId: true } });
        for (const machine of machines) byId.set(machine.id, machine);
    }
    for (const row of rows) {
        const machine = row.enrolledMachineId ? byId.get(row.enrolledMachineId) : null;
        if (machine && isCurrentMachineManagedEnrollment(row, machine, homeId)) result.set(machine.id, row);
    }
    return result;
}

export function isCurrentMachineManagedEnrollment(
    row: Pick<StoredManagedMachine, 'homeId' | 'admittedInput' | 'custodianAccountId'>,
    machine: Pick<Prisma.MachineGetPayload<Record<string, never>>, 'accountId' | 'revokedAt' | 'replacedByMachineId'>,
    homeId: string | null,
): boolean {
    return row.homeId === homeId && machine.accountId === readManagedEnrollmentAccountId(row)
        && classifyMachineAvailabilityState(machine) === 'available';
}

export function managedWorkspaceSyncStorageSelect() {
    return {
        homeId: true, custodianAccountId: true, admittedInput: true,
        creationState: true, allocation: true, archivedAt: true,
    } as const satisfies Prisma.ManagedMachineSelect;
}

const WORKSPACE_SYNC_ENDPOINT_MACHINE_SELECT = {
    id: true, accountId: true, installationId: true, revokedAt: true, replacedByMachineId: true,
    operationProtocolCapabilities: true, operationProtocolCapabilitiesRevision: true,
    managedResource: { select: managedWorkspaceSyncStorageSelect() },
} as const satisfies Prisma.MachineSelect;

type WorkspaceSyncEndpointMachine = Prisma.MachineGetPayload<{ select: typeof WORKSPACE_SYNC_ENDPOINT_MACHINE_SELECT }>;
type WorkspaceSyncStorageMachine = Pick<WorkspaceSyncEndpointMachine, 'accountId' | 'revokedAt' | 'replacedByMachineId' | 'managedResource'>;

/** A current workspace executes on the admitted Machine's own storage. */
export async function readMachineDevcontainerWorkspaceSyncEndpointInTx(tx: Tx, input: Readonly<{
    accountServerId: string; machineId: string; rootPath: string;
    operation: Readonly<{ actorAccountId: string; rpcMethod: string }> & MachineOperationRequesterContext;
    prefetchedMachine?: WorkspaceSyncEndpointMachine | null;
}>): Promise<Readonly<{ custodianAccountId: string; machineId: string; installationId: string }> | null> {
    const homeId = await readCurrentServerIdentityId(process.env, tx);
    if (input.accountServerId !== homeId) return null;
    const machine = input.prefetchedMachine !== undefined
        ? input.prefetchedMachine
        : await tx.machine.findUnique({ where: { id: input.machineId }, select: WORKSPACE_SYNC_ENDPOINT_MACHINE_SELECT });
    if (!machine?.installationId || !hasCurrentMachineWorkspaceSyncStorage(machine, homeId)
        || !isMachineOperationSupportedForRequester({ ...input.operation, machine })) return null;
    return { custodianAccountId: machine.accountId, machineId: machine.id, installationId: machine.installationId };
}

/** A storage association stays authoritative even when its enrolled resource is stale. */
function hasCurrentMachineWorkspaceSyncStorage(machine: WorkspaceSyncStorageMachine, homeId: string | null): boolean {
    const enrollment = machine.managedResource;
    return enrollment === null
        ? classifyMachineAvailabilityState(machine) === 'available'
        : isCurrentMachineManagedEnrollment(enrollment, machine, homeId) && isManagedMachineInUse(enrollment);
}

export async function hasCurrentMachineWorkspaceSyncStorageInTx(tx: Tx,
    input: Readonly<{ accountServerId: string; machine: WorkspaceSyncStorageMachine }>,
): Promise<boolean> {
    const homeId = await readCurrentServerIdentityId(process.env, tx);
    return input.accountServerId === homeId && hasCurrentMachineWorkspaceSyncStorage(input.machine, homeId);
}

/** Physical workspace routing consumes the retained enrollment/controller fact, never Machine metadata. */
export async function readMachineDevcontainerWorkspaceSyncRouteInTx(tx: Tx, input: Readonly<{
    accountServerId: string; childMachineId: string; childRootPath: string;
    parentMachineId: string; releaseOnly: boolean;
    operation: Readonly<{ actorAccountId: string; rpcMethod: string }> & MachineOperationRequesterContext;
}>): Promise<Readonly<{ custodianAccountId: string; parentMachineId: string; parentInstallationId: string }> | null> {
    if (input.releaseOnly) {
        // Past workspace custody belongs to the parent's existing prepared-operation map.
        // Rebuild may clear enrollment or revoke the borrower's grant before release;
        // this route can only reach commit/abort/release, never a fresh native/copy operation.
        if (input.accountServerId !== await readCurrentServerIdentityId(process.env, tx)) return null;
        const [source, parent] = await Promise.all([
            tx.machine.findUnique({ where: { id: input.childMachineId } }).then(decodeMachineStoredContent),
            tx.machine.findUnique({ where: { id: input.parentMachineId } }).then(decodeMachineStoredContent),
        ]);
        if (!source || !parent
            || classifyMachineAvailabilityState(source) !== 'available'
            || !isMachineOperationSupportedForRequester({ ...input.operation, machine: parent })
            || classifyMachineAvailabilityState(parent) !== 'available' || !parent.installationId) return null;
        if (source.accountId !== parent.accountId) {
            // Foreign physical custody must still be this managed guest's exact
            // controller. Rebuild already retains the former enrollment until
            // its replacement retires the old Machine; no workspace history is
            // needed. The prepared-operation owner checks the original root,
            // operation and caller authority, not the rebuilt resource's root.
            const retained = await tx.managedMachine.findMany({ where: {
                homeId: input.accountServerId, custodianAccountId: parent.accountId,
                controllerMachineId: parent.id, controllerInstallationId: parent.installationId,
                OR: [{ enrolledMachineId: source.id },
                    { admittedInput: jsonPathEquals(['replacementEnrollment', 'machineId'], source.id) }],
            }, select: { admittedInput: true, custodianAccountId: true, enrolledMachineId: true } });
            if (!retained.some(row => readManagedEnrollmentAccountId(row) === source.accountId
                && (row.enrolledMachineId === source.id
                    || readManagedAdmissionState(row.admittedInput).replacementEnrollment?.machineId === source.id))) return null;
        }
        return { custodianAccountId: parent.accountId, parentMachineId: input.parentMachineId,
            parentInstallationId: parent.installationId };
    }
    // Former host-root forwarding cannot admit new filesystem work. Retained
    // prepared operations above may still release their original custody.
    return null;
}

/** Whether the provider's machine exists and is kept. An encrypted preset seals the resource itself in its launch. */
function isManagedMachineInUse(row: Pick<StoredManagedMachine, 'creationState' | 'allocation' | 'archivedAt'>): boolean {
    return row.creationState === 'active' && row.allocation === 'bound' && row.archivedAt === null;
}

function readCurrentStoredManagedResource(
    row: Pick<StoredManagedMachine, 'creationState' | 'allocation' | 'archivedAt' | 'resource'>,
): ManagedResourceV1 | null {
    if (!isManagedMachineInUse(row)) return null;
    const resource = createStoredReadSchema(ManagedResourceV1Schema).safeParse(row.resource);
    return resource.success ? resource.data : null;
}

function readStoredManagedDevcontainerChild(
    row: Pick<StoredManagedMachine, 'id' | 'controllerMachineId' | 'enrolledMachineId' | 'creationState' | 'allocation' | 'archivedAt' | 'resource'>,
): DevcontainerChildProjectionV1 | null {
    if (!row.controllerMachineId) return null;
    const resource = readCurrentStoredManagedResource(row);
    if (!resource) return null;
    return deriveManagedDevcontainerChildProjectionV1({ managedMachineId: row.id, controllerMachineId: row.controllerMachineId,
        enrolledMachineId: row.enrolledMachineId ?? undefined, resource }) ?? null;
}

type ManagedCurrentnessInput = Readonly<{
    homeId: string; managedId: string; expectedIntentRevision: number; requestId: string;
    controller?: { machineId: string; installationId: string };
}>;
type ManagedCurrentnessOptions = Readonly<{
    requestAuthority?: "creation" | "intent"; allowCanceledResourceReport?: boolean; allowInactiveCurrentIntent?: boolean;
}>;

export async function requireCurrentManagedMachineInTx(tx: Tx, input: ManagedCurrentnessInput, options?: ManagedCurrentnessOptions): Promise<StoredManagedMachine> {
    return requireCurrentManagedMachineRowInTx(tx, await readManagedMachineInTx(tx, input), input, options);
}

/** Uses the exact row already read by the caller in this snapshot. */
export async function requireCurrentManagedMachineRowInTx<
    Row extends Pick<StoredManagedMachine, 'homeId' | 'controllerMachineId' | 'controllerInstallationId' | 'admittedInput' | 'admittedActionRequestId' | 'creationState' | 'archivedAt' | 'intentRevision'>,
>(tx: Tx, row: Row,
    input: Omit<ManagedCurrentnessInput, 'homeId' | 'managedId'>, options: ManagedCurrentnessOptions = {}): Promise<Row> {
    // Native work was admitted with the controller's then-current authority.
    // Follow-ups prove the retained controller identity below; fresh admission
    // and the signed-request verifier own controller lifecycle, not this check.
    await requireManagedHomeInTx(tx, row.homeId);
    const creation = options.requestAuthority === "creation" || options.allowCanceledResourceReport === true;
    const currentAdmission = !creation && !row.controllerMachineId && input.controller
        ? readManagedAdmissionState(row.admittedInput).currentAdmission : undefined;
    const controller = readManagedController(row)
        ?? (currentAdmission?.kind === 'policy' ? currentAdmission.request.controller : undefined);
    if (!sameManagedInput(controller, input.controller)) {
        throw new ManagedMachineError("controller_retired");
    }
    if ((creation ? row.admittedActionRequestId : readManagedCurrentRequestId(row)) !== input.requestId) throw new ManagedMachineError("request_conflict");
    const retiredCreation = row.creationState !== "active" || row.archivedAt !== null;
    if (!options.allowCanceledResourceReport && !options.allowInactiveCurrentIntent && retiredCreation) throw new ManagedMachineError("enrollment_retired");
    const lateInactiveAllocation = options.allowCanceledResourceReport === true && retiredCreation;
    if (!lateInactiveAllocation && row.intentRevision !== input.expectedIntentRevision) throw new ManagedMachineError("intent_changed");
    if (lateInactiveAllocation && input.expectedIntentRevision > row.intentRevision) throw new ManagedMachineError("intent_changed");
    return row;
}

export function sameManagedInput(left: unknown, right: unknown): boolean {
    return left === undefined || right === undefined ? left === right : pluginJsonValuesEqual(left, right);
}

/** Opaque rows retain bound lifecycle authority without retaining a provider-native identity at Home. */
export function hasBoundManagedLifecycle(row: Pick<StoredManagedMachine, 'presetId' | 'launch' | 'allocation' | 'resource'>): boolean {
    return row.allocation === 'bound' && (isStoredOpaquePresetMachine(row) || row.resource !== null);
}

/** The retained carrier owns whether enrollment compares public native identity or keeps it sealed. */
export function matchesManagedEnrollmentResource(row: Pick<StoredManagedMachine, 'presetId' | 'launch'> & { resource: unknown }, resource: unknown): boolean {
    return isStoredOpaquePresetMachine(row) ? resource === undefined : sameManagedInput(row.resource, resource);
}

/** The digest of the admitted acquisition; historical rows retained it only under their Setup carrier. */
export function readManagedAcquisitionDigest(admitted: StoredManagedAdmission): string | undefined {
    return admitted.requestEnvelopeDigest ?? admitted.machineSetup?.requestEnvelopeDigest;
}

/**
 * Creation Setup children bind the exact admitted acquisition. Like enrollment,
 * an opaque row retains only Setup lifecycle and the sealed preset address:
 * whether the sealed recipe declares Setup is the keyholder's decision, so an
 * unrecorded opaque Setup may still run. Readable rows keep their recorded Setup.
 */
export function readManagedCreationSetup(row: StoredManagedMachine): Readonly<{
    requestEnvelopeDigest: string | undefined;
    state: NonNullable<ManagedMachineV1['machineSetup']>['state'] | undefined;
    runnable: boolean;
    preset: Readonly<{ id: string; revision: number; setupRevision?: number; contentEncryptionMode: 'plain' | 'e2ee' }> | undefined;
    oneOff: Readonly<{ requestId: string; setupContent: { t: 'plain'; v: MachineSetupV1 } | { t: 'encrypted'; c: string } }> | undefined;
}> {
    const admission = readManagedAdmissionState(row.admittedInput);
    const machine = projectManagedMachine(row);
    const opaque = isStoredOpaquePresetMachine(row);
    const state = machine.machineSetup?.state;
    const recorded = opaque || machine.machineSetup !== undefined;
    const preset = machine.preset && recorded ? { id: machine.preset.id, revision: machine.preset.revision,
        ...(machine.preset.setupRevision === undefined ? {} : { setupRevision: machine.preset.setupRevision }),
        contentEncryptionMode: machine.preset.contentEncryptionMode } : undefined;
    const computeInput = admission.computeInput;
    // A controllerless one-off retains progress separately from the reviewed content.
    const plainSetup = 'reviewedFacts' in machine ? machine.reviewedFacts?.setup : undefined;
    const oneOffSetup = row.presetId === null && row.controllerMachineId === null && state !== undefined
        && computeInput?.selection.kind === 'one-off'
        ? ('oneOffSetupContent' in computeInput ? computeInput.oneOffSetupContent : undefined)
            ?? (plainSetup ? { t: 'plain' as const, v: plainSetup } : undefined)
        : undefined;
    const oneOff = oneOffSetup && { requestId: row.admittedActionRequestId, setupContent: oneOffSetup };
    const digest = readManagedAcquisitionDigest(admission);
    // A computer its Home created retains its acquisition digest in hex; signed continuations carry these bytes in base64url.
    return { requestEnvelopeDigest: digest && /^[0-9a-f]{64}$/u.test(digest) ? Buffer.from(digest, 'hex').toString('base64url') : digest, state,
        runnable: (preset !== undefined || oneOff !== undefined)
            && state !== 'succeeded' && state !== 'skipped' && !isHostedBootstrapLoginRetirement(machine.machineSetup),
        preset, oneOff };
}

type ManagedPublicationRoles = Awaited<ReturnType<typeof resolveEffectiveMachineAccessForMachinesInTx>>;

function managedPolicyMachineIds(row: StoredManagedMachine): string[] {
    return [row.controllerMachineId, row.enrolledMachineId].filter((id): id is string => id !== null);
}

function projectManagedPolicyPublicationAudience(row: StoredManagedMachine, admittedInput: StoredManagedMachine['admittedInput'],
    audiences: ReadonlyMap<string, string[]>, access: ManagedPublicationRoles) {
    const controllerAccountIds = row.controllerMachineId ? audiences.get(row.controllerMachineId) ?? [] : managedCustodianPublicationAccountIds(row);
    const candidates = [...new Set([...controllerAccountIds, ...(row.enrolledMachineId ? audiences.get(row.enrolledMachineId) ?? [] : [])])];
    const recipients = candidates.filter(accountId => resolveManagedMachineRole(row, accountId,
        row.controllerMachineId ? access.get(row.controllerMachineId)?.get(accountId) ?? null : null,
        row.enrolledMachineId ? access.get(row.enrolledMachineId)?.get(accountId) ?? null : null));
    const creatorAccountId = readManagedAdmissionState(admittedInput).enrollmentAccountId;
    return { controllerAccountIds,
        resourceAccountIds: [...new Set([...recipients, ...(creatorAccountId ? [creatorAccountId] : [])])] };
}

async function readManagedPolicyPublicationFactsInTx(tx: Tx, rows: readonly StoredManagedMachine[], additionalMachineIds: readonly string[] = []) {
    const machineIds = [...new Set(rows.flatMap(managedPolicyMachineIds))];
    const audiences = await readMachineAudienceAccountIdsForMachinesInTx(tx, [...machineIds, ...additionalMachineIds]);
    const access = await resolveEffectiveMachineAccessForMachinesInTx(tx, { machineIds,
        accountIds: [...new Set([...machineIds.flatMap(id => audiences.get(id) ?? []),
            ...rows.flatMap(managedCustodianPublicationAccountIds)])] });
    return { audiences, access };
}

/** The same audience is prepared by enclosing lifecycle mutations before locks. */
export async function readManagedMachinePolicyPublicationAudienceInTx(tx: Tx, row: StoredManagedMachine,
    admittedInput = row.admittedInput) {
    const { audiences, access } = await readManagedPolicyPublicationFactsInTx(tx, [row]);
    return projectManagedPolicyPublicationAudience(row, admittedInput, audiences, access);
}

export async function readManagedMachinesPolicyPublicationAccountIdsInTx(tx: Tx, rows: readonly StoredManagedMachine[]): Promise<string[]> {
    const { audiences, access } = await readManagedPolicyPublicationFactsInTx(tx, rows);
    return [...new Set(rows.flatMap(row =>
        projectManagedPolicyPublicationAudience(row, row.admittedInput, audiences, access).resourceAccountIds))];
}

export async function publishManagedMachinePolicyChangeInTx(tx: Tx,
    row: Pick<StoredManagedMachine, 'id' | 'controllerMachineId'>, accountIds: readonly string[]): Promise<void> {
    await markAccountsChanged(tx, { accountIds, kind: 'account', entityId: row.id,
        hint: { managedMachinePolicy: true, ...(row.controllerMachineId ? { machineId: row.controllerMachineId } : {}) } satisfies ManagedMachinePolicyChangeHintV1 });
}

/**
 * Tells everybody who sees this computer about a change. `row` is the row as it was before the write: the computer's
 * own state (Asleep, Stopping…) goes out only when it differs from that, so the new row would send nothing.
 */
export function invalidateManagedMachineInTx(tx: Tx, row: StoredManagedMachine): Promise<void> {
    return invalidateManagedMachinesInTx(tx, [row]);
}

export async function invalidateManagedMachinesInTx(tx: Tx, rows: readonly StoredManagedMachine[]): Promise<void> {
    if (rows.length === 0) return;
    const rowIds = rows.map(row => row.id);
    // Read current ManagedMachine rows once and reuse across the publication fence passes
    // (the caller row write already holds the row lock; audience/access facts are still re-read per fence pass).
    const freshById = new Map<string, StoredManagedMachine>();
    for (const ids of portableQueryChunks({ values: rowIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        for (const row of await tx.managedMachine.findMany({ where: { id: { in: [...ids] } } })) freshById.set(row.id, row);
    }
    const freshByEnrolledMachineId = new Map<string, StoredManagedMachine>();
    for (const fresh of freshById.values()) {
        if (fresh.enrolledMachineId) freshByEnrolledMachineId.set(fresh.enrolledMachineId, fresh);
    }
    const { changes } = await fenceManagedMachinePublicationInTx(tx, async () => {
        const pairs = rows.map(row => {
            const fresh = freshById.get(row.id) ?? null;
            const enrollmentChanged = row.enrolledMachineId !== (fresh?.enrolledMachineId ?? null);
            const childIds = [...new Set([row.enrolledMachineId, fresh?.enrolledMachineId]
                .filter((id): id is string => id != null))];
            return { row, fresh, enrollmentChanged, childIds };
        });
        const childMachineIds = [...new Set(pairs.flatMap(pair => pair.childIds))];
        const changedEnrollmentIds = [...new Set(pairs.flatMap(pair => pair.enrollmentChanged ? pair.childIds : []))];
        const references = new Map<string, ReturnType<typeof serializeManagedMachineRef>>();
        for (const ids of portableQueryChunks({ values: changedEnrollmentIds, bindingsPerValue: 1, fixedBindings: 1 })) {
            const machines = await tx.machine.findMany({ where: { id: { in: [...ids] } },
                select: { id: true, managedResource: { select: { id: true, homeId: true } } } });
            for (const machine of machines) references.set(machine.id, serializeManagedMachineRef(machine));
        }
        const { audiences, access } = await readManagedPolicyPublicationFactsInTx(tx, rows, childMachineIds);
        const childrenByMachineId = await readMachineDevcontainerChildrenInTx(tx, childMachineIds, freshByEnrolledMachineId);
        const wakeProjections = await withManagedWakeAvailabilityInTx(tx, pairs.flatMap(({ row, fresh }) =>
            [{ managedResource: row }, { managedResource: fresh }]));
        const changes = pairs.map(({ row, fresh, enrollmentChanged, childIds }, index) => {
            const { controllerAccountIds, resourceAccountIds } = projectManagedPolicyPublicationAudience(
                row, fresh ? fresh.admittedInput : row.admittedInput, audiences, access);
            const previous = readStoredManagedDevcontainerChild(row);
            const beforeWakeProjection = wakeProjections[2 * index];
            const currentWakeProjection = wakeProjections[2 * index + 1];
            const children = childIds.flatMap(machineId => {
                const child = childrenByMachineId.get(machineId) ?? null;
                const before = row.enrolledMachineId === machineId ? previous : null;
                const beforeWake = serializeManagedInputRuntime({ id: machineId, ...beforeWakeProjection });
                const managedInputRuntime = serializeManagedInputRuntime({ id: machineId, ...currentWakeProjection });
                const previousRentalWakeOwner = serializeManagedRentalWakeOwner(beforeWakeProjection, beforeWake);
                const rentalWakeOwnerAccountId = serializeManagedRentalWakeOwner(currentWakeProjection, managedInputRuntime);
                const managedMachineRef = enrollmentChanged ? references.get(machineId) : undefined;
                if (managedMachineRef === undefined
                    && previousRentalWakeOwner === rentalWakeOwnerAccountId
                    && pluginJsonValuesEqual(beforeWake, managedInputRuntime)
                    && managedDevcontainerChildProjectionsEqualV1(before ?? undefined, child ?? undefined)) return [];
                return [{ machineId, child, managedInputRuntime, managedMachineRef, rentalWakeOwnerAccountId, accountIds: audiences.get(machineId) ?? [] }];
            });
            return { row, controllerAccountIds, resourceAccountIds,
                controllerReplaced: fresh !== null && fresh.controllerMachineId !== row.controllerMachineId, children };
        });
        return { changes, accountIds: [...new Set(changes.flatMap(change =>
            [...change.resourceAccountIds, ...change.children.flatMap(child => child.accountIds)]))] };
    });
    for (const { row, controllerAccountIds, resourceAccountIds, controllerReplaced, children } of changes) {
        await publishManagedMachinePolicyChangeInTx(tx, row, resourceAccountIds);
        // Old/new controller publications coalesce at the same Account-row key.
        // Retain the former controller's retirement wake under its own Machine key.
        if (controllerReplaced && row.controllerMachineId) await markAccountsChanged(tx, {
            accountIds: controllerAccountIds, kind: 'machine', entityId: row.controllerMachineId,
        });
        for (const { machineId, child, managedMachineRef, managedInputRuntime, rentalWakeOwnerAccountId, accountIds: childAccountIds } of children) {
            const cursors = await markAccountsChanged(tx, { accountIds: childAccountIds, kind: 'machine', entityId: machineId });
            const recipientAccess = child
                ? await resolveMachineAccessForActorsInTx(tx, { machineId, actorAccountIds: cursors.map(publication => publication.accountId) })
                : null;
            for (const publication of cursors) {
                const { accountId } = publication;
                const access = recipientAccess?.get(accountId);
                const devcontainerChild = access?.accessState === 'ready' ? child : null;
                afterTx(tx, () => eventRouter.emitUpdate({ userId: accountId,
                    payload: buildUpdateMachineUpdate(machineId, publication.resolveCursor(), randomKeyNaked(12), undefined, undefined, {
                        devcontainerChild, managedInputRuntime, rentalWakeOwnerAccountId, ...(managedMachineRef !== undefined ? { managedMachineRef } : {}),
                    }),
                    recipientFilter: { type: 'machine-scoped-only', machineId } }));
            }
        }
    }
}
