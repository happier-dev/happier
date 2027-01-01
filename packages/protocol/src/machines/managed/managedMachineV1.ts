import { createStoredReadSchema, exactAnswerPart } from '../../json/storedReadSchema.js';
import * as z from '../../zodRuntimePolicy.js';
export { classifyManagedMachineAllocationV1, type ManagedMachineAllocationPresentationV1 } from './managedAllocationPresentationV1.js';
import { ManagedMachineBirthSourceV1Schema } from './birthSourceV1.js';
import { lazyDefinition } from '../../lazyZodSchema.js';
import { MANAGED_CANCEL_ACTION_ID_V1, MANAGED_DELETE_ACTION_ID_V1, MANAGED_POWER_SET_ACTION_ID_V1 } from './actionIdsV1.js';
import { RetentionV1Schema, ReusableRetentionV1Schema } from './retentionV1.js';
export { RetentionV1Schema, ReusableRetentionV1Schema, type RetentionV1 } from './retentionV1.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { PluginContributionIdentityV1Schema } from '../../plugins/contributionIdentity.js';
import { PluginJsonValueV2Schema } from '../../plugins/contributions/jsonSchema.js';
import { QualifiedConnectedAccountRefSchema } from '../../connect/qualifiedConnectedAccountPersistence.js';
import { QualifiedConnectedAccountPurposeV1Schema } from '../../connect/connectedAccountPurposeIdentity.js';
import { QualifiedConnectedAccountPurposeTeamResourceSelectionV1Schema, type ConnectedAccountActionFormOwnOrTeamSelectionV1 } from '../../connect/connectedAccountPurposeBindings.js';
import { ManagedControllerV1Schema, managedResourceLifecycleFieldsV1 } from './managedResourceDependencyV1.js';
export { ManagedControllerV1Schema } from './managedResourceDependencyV1.js';
import { createManagedConfigurationFactsV1Schema } from './managedConfigurationV1.js';
import { ManagedGuestPlatformV1Schema, ManagedResourceV1Schema, ManagedNativeOperationReferenceV1Schema, ManagedOpaquePresetObservationV1Schema, ManagedRecoveryHintV1Schema, ProviderObservationV1Schema, SharedSavedSecretRefV1Schema, SupportedNativeIntentSchema } from './providerFactsV1.js';
import { DevcontainerChildProjectionV1Schema, deriveManagedDevcontainerChildProjectionV1, managedDevcontainerChildProjectionsEqualV1 } from './devcontainerV1.js';
import { MachineSetupV1Schema } from './machineSetupV1.js';
import { MachineSetupSourceFactsMapV1Schema } from '../setup/machineSetupSourceFactsV1.js';
import { ManagedMachineEnrollmentIdentityV1Schema } from './enrollmentIdentityV1.js';
import { GuestCliIdentityV1Schema } from '../../features/payload/capabilities/guestCliIdentityV1.js';
import { MachineAccessRoleV1Schema } from '../machineAccessV1.js';
import { MachineInstallationMlDsa65PublicKeySchema, MachineInstallationRecipientPublicationV1Schema } from '../identity/installationKeySchemas.js';
import { AccountEncryptionModeSchema } from '../../features/payload/capabilities/encryptionCapabilities.js';
export { ManagedMachineEnrollmentIdentityV1Schema, resolveManagedMachineEnrollmentAdminAccessV1, matchesManagedMachineEnrollmentAdminAccessV1,
  MANAGED_MACHINE_CREATION_CHILD_ACTION_IDS_V1, resolveManagedMachineEnrollmentAgentIsolationV1, matchesManagedMachineEnrollmentAgentIsolationV1,
  type ManagedMachineEnrollmentIdentityV1 } from './enrollmentIdentityV1.js';

const id = () => z.string().check(z.trim(), z.minLength(1));
/** Home's exact enrolled resource identity; absence is an observed null on Machine projections. */
export const ManagedMachineRefV1Schema = lazyDefinition(() => z.strictObject({ homeId: id(), managedId: id() }));
export type ManagedMachineRefV1 = z.infer<typeof ManagedMachineRefV1Schema>;
/** Recipient-safe accepted-input wake presentation; it grants no manual power authority. */
export const ManagedMachineInputWakeV1Schema = lazyDefinition(() => z.enum(['asleep', 'starting']));
export type ManagedMachineInputWakeV1 = z.infer<typeof ManagedMachineInputWakeV1Schema>;

/** Current finite wake transport readiness; this grants no Action or controller custody. */
export const ManagedMachineNewSessionWakeV1Schema = lazyDefinition(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('available') }),
    z.strictObject({ kind: z.literal('unavailable'), reason: z.enum(['no_controller', 'controller_unavailable']) }),
]));
export type ManagedMachineNewSessionWakeV1 = z.infer<typeof ManagedMachineNewSessionWakeV1Schema>;

/** How accepted input wakes a parked Machine, without exposing its controller. */
export const ManagedAsleepWakeV1Schema = lazyDefinition(() => z.enum(['onSend', 'waitsForController', 'off']));
export type ManagedAsleepWakeV1 = z.infer<typeof ManagedAsleepWakeV1Schema>;

/** Native qualification is independent of the exact guest's live reachability. */
export const ManagedMachineInputRuntimeV1Schema = lazyDefinition(() => z.strictObject({
    nativeReady: z.boolean(),
    wakeState: z.nullable(ManagedMachineInputWakeV1Schema),
    newSessionWake: z.optional(ManagedMachineNewSessionWakeV1Schema),
    asleepWake: z.optional(ManagedAsleepWakeV1Schema),
    /** Current lifecycle only; automatic wake eligibility stays in wakeState. Older Homes omit it. */
    state: z.optional(z.nullable(z.union([ManagedMachineInputWakeV1Schema, z.enum(['stopping', 'absent'])]))),
}));
export type ManagedMachineInputRuntimeV1 = z.infer<typeof ManagedMachineInputRuntimeV1Schema>;
/** Released 0.2 Home rows omit this projection; explicit invalid references still fail. */
export const ManagedMachineRefReadV1Schema = lazyDefinition(() => z._default(z.nullable(createStoredReadSchema(ManagedMachineRefV1Schema)), null));
/** Setup belongs to the immutable admitted preset snapshot, independently of Join. */
export const ManagedMachineSetupV1Schema = lazyDefinition(() => z.strictObject({
  setup: MachineSetupV1Schema,
  sourceFacts: z.optional(MachineSetupSourceFactsMapV1Schema),
  state: z.enum(['pending', 'running', 'succeeded', 'failed', 'skipped']),
  operation: z.optional(z.strictObject({ operationId: id() })),
  /** Server settlement clock; replay never substitutes a reader's clock. */
  settledAtMs: z.optional(z.number().check(z.int(), z.nonnegative())),
  errorCode: z.optional(id()),
}).check(z.superRefine((value, context) => {
  if (value.state !== 'failed' && value.errorCode !== undefined) context.addIssue({ code: 'custom', path: ['errorCode'], message: 'Only failed setup retains an error.' });
})));
export type ManagedMachineSetupV1 = z.infer<typeof ManagedMachineSetupV1Schema>;
/** Chosen with acquisition; the existing birth owner binds its exact source once. */
export const ManagedCreationScopeRetentionChoiceV1Schema = lazyDefinition(() => z.strictObject({ effect: z.enum(['stop', 'delete']) }));
export const ManagedCreationScopeRetentionV1Schema = lazyDefinition(() => z.strictObject({
  ...ManagedCreationScopeRetentionChoiceV1Schema.def.shape,
  afterMs: z.optional(z.number().check(z.gt(0))),
  source: z.optional(ManagedMachineBirthSourceV1Schema),
  /** The source lifecycle selected this policy; this is not effect settlement. */
  endedAt: z.optional(z.number().check(z.gte(0))),
}));
export type ManagedCreationScopeRetentionV1 = z.infer<typeof ManagedCreationScopeRetentionV1Schema>;
/** Public carrier for one admitted preset/resource, never ordinary Machine access. */
export const ManagedControllerAccessV1Schema = lazyDefinition(() => z.strictObject({
  installationMlDsa65PublicKey: MachineInstallationMlDsa65PublicKeySchema,
  recipient: z.optional(MachineInstallationRecipientPublicationV1Schema),
  custodian: z.strictObject({ accountId: id() }),
}));
export type ManagedControllerAccessV1 = z.infer<typeof ManagedControllerAccessV1Schema>;
/** A host submission fact, independently displayed from native power observations. */
export const SubmittedNativeEffectV1Schema = lazyDefinition(() => z.strictObject({
  intentRevision: z.int().check(z.gte(0)), requestId: id(), intent: SupportedNativeIntentSchema, controller: z.optional(ManagedControllerV1Schema),
  reviewedEffectDigest: z.optional(id()),
}));
const ManagedAccountCredentialSelectionV1Schema = lazyDefinition(() => z.strictObject({ purpose: QualifiedConnectedAccountPurposeV1Schema, account: asProtocolZod(QualifiedConnectedAccountRefSchema) }));
export const ManagedCredentialSelectionV1Schema = lazyDefinition(() => z.union([
  ManagedAccountCredentialSelectionV1Schema, QualifiedConnectedAccountPurposeTeamResourceSelectionV1Schema,
]));
export type ManagedCredentialSelectionV1 = z.infer<typeof ManagedCredentialSelectionV1Schema>;
export function readManagedCredentialSelectionValueV1(credential: ManagedCredentialSelectionV1): ConnectedAccountActionFormOwnOrTeamSelectionV1 {
  return 'account' in credential ? credential.account : { teamId: credential.teamId, selection: credential.selection };
}
export function createManagedCredentialSelectionV1(purpose: ManagedCredentialSelectionV1['purpose'], value: ConnectedAccountActionFormOwnOrTeamSelectionV1): ManagedCredentialSelectionV1 {
  return 'accountId' in value ? { purpose, account: value } : { purpose, ...value };
}
function credentialSelections<T extends z.core.$ZodType<z.infer<typeof ManagedCredentialSelectionV1Schema>>>(schema: T) {
  return z.array(schema).check(z.superRefine((credentials, context) => {
    const seen = new Set<string>();
    credentials.forEach((credential, index) => {
      const key = JSON.stringify([credential.purpose.consumer.pluginId, credential.purpose.consumer.localId, credential.purpose.purpose]);
      if (seen.has(key)) context.addIssue({ code: 'custom', path: [index, 'purpose'], message: 'Each credential purpose is selected once.' });
      seen.add(key);
    });
  }));
}
export const ManagedCredentialSelectionsV1Schema = lazyDefinition(() => credentialSelections(ManagedCredentialSelectionV1Schema));
export const RetainedManagedCredentialSelectionsV1Schema = lazyDefinition(() => credentialSelections(z.union([z.strictObject({
  ...ManagedAccountCredentialSelectionV1Schema.shape, configurationRevision: z.optional(z.nullable(id())),
}), QualifiedConnectedAccountPurposeTeamResourceSelectionV1Schema])));
/** A retained selection's controller-captured basis is not a chooser input; native reads take the plain selection. */
export function projectRetainedManagedCredentialSelectionsV1(
  credentials: z.infer<typeof RetainedManagedCredentialSelectionsV1Schema>,
): ManagedCredentialSelectionV1[] {
  return credentials.map(credential => {
    if (!('configurationRevision' in credential)) return credential;
    const { configurationRevision: _basis, ...selection } = credential;
    return selection;
  });
}
export function createValidatedLaunchSnapshotV1Schema<T extends z.core.$ZodType>(choices: T) {
  return z.strictObject({ provider: asProtocolZod(PluginContributionIdentityV1Schema), schemaVersion: z.int().check(z.gt(0)), name: id(), choices, credentials: z.optional(ManagedCredentialSelectionsV1Schema) });
}
export const ValidatedLaunchSnapshotV1Schema = lazyDefinition(() => createValidatedLaunchSnapshotV1Schema(PluginJsonValueV2Schema));
/** Controller-captured connection basis; never admitted as a chooser/preset input. */
export function createRetainedManagedLaunchSnapshotV1Schema<T extends z.core.$ZodType>(choices: T) {
  return z.strictObject({ ...createValidatedLaunchSnapshotV1Schema(choices).shape,
    credentials: z.optional(RetainedManagedCredentialSelectionsV1Schema) });
}
export const RetainedManagedLaunchSnapshotV1Schema = lazyDefinition(() => createRetainedManagedLaunchSnapshotV1Schema(PluginJsonValueV2Schema));
export const HOSTED_SANDBOX_DELETE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Persisted hosted Cloud sandbox lifecycle dates (distinct from terminal ManagedMachine.archivedAt).
 * Fields it doesn't know are dropped: a row keeps the ones an earlier version wrote, and one such row must not hide the whole list.
 */
export const ManagedHostedLifecycleV1Schema = lazyDefinition(() => z.object({
  state: z.enum(['running', 'stopped']),
  stoppedAt: z.optional(z.number().check(z.int(), z.nonnegative())),
  deleteAt: z.nullable(z.number().check(z.int(), z.nonnegative())),
  lapsedAt: z.optional(z.number().check(z.int(), z.nonnegative())),
}));
export type ManagedHostedLifecycleV1 = z.infer<typeof ManagedHostedLifecycleV1Schema>;

/** What the Home does with a computer it runs itself. The Home writes these on the row; an opened snapshot keeps them. */
function managedHomeControlFieldsV1() {
  return {
    /** Home owns this Broker-funded row's Start, Stop, Delete and Cancel; the Account adds no native effect. */
    homeStop: z.optional(z.literal(true)),
    /** Home owns the Start, Stop, Delete and Cancel of this row too, with the provider key its owner lets it use. */
    homePower: z.optional(z.literal(true)),
    /** What the Home makes this computer for, such as the Run waiting for it. Only the person it is made for receives it. */
    creationRequestId: z.optional(id()),
    /** Home makes this computer itself for the person's own press; `pending` until its setup and the Start it was given are done.
     * Fields a reader doesn't know are dropped: one such row must not hide the whole list. */
    homeCreation: z.optional(z.object({ pending: z.optional(z.literal(true)), errorCode: z.optional(id()),
      /** The Run it starts first, which exists only from then on. `workflow` names a saved or offered one. Only its person receives it. */
      run: z.optional(z.object({ runId: id(), title: z.optional(z.string()), workflow: z.optional(id()) })) })),
    /** Why the Home could not carry out the last Start: a code, never the provider's words. Only managers receive it; the next power change ends it. */
    startRefusal: z.optional(id()),
  };
}

/**
 * Unrefined field owner shared by admission-only structural projections.
 * Consumers may omit private leaves from this shape; cross-field invariants
 * remain owned exclusively by `createManagedMachineV1Schema` below.
 */

export function createManagedMachineV1BaseShape<Launch extends z.core.$ZodType, Native extends z.core.$ZodType, Operation extends z.core.$ZodType = typeof PluginJsonValueV2Schema>(launch: Launch, native: Native, nativeOperation?: Operation) {
  return {
    ...managedResourceLifecycleFieldsV1(),
    enrollmentAccountId: z.optional(id()),
    /** Direct Workflow birth, including when its ordinary retention is kept. */
    workflowRunId: z.optional(id()),
    /** Home-issued original enrollment pin; Update uses its own recovery admission. */
    guestCli: z.optional(GuestCliIdentityV1Schema),
    /** Installed-controller admission provenance for a local Session sandbox. */
    acquisitionMode: z.optional(z.literal('resource-bound')),
    /** Existing guest probed by the installed custodian before Home admission. */
    workspaceAttachment: z.optional(ManagedGuestPlatformV1Schema),
    /** Captured author mode for a preset snapshot; readers must not use their own Account mode. */
    preset: z.optional(z.strictObject({ id: id(), revision: z.int().check(z.gte(0)),
      configurationRevision: z.optional(z.int().check(z.gte(0))), setupRevision: z.optional(z.int().check(z.gte(0))),
      contentEncryptionMode: AccountEncryptionModeSchema })),
    launch: createRetainedManagedLaunchSnapshotV1Schema(launch),
    controllerAccess: z.optional(exactAnswerPart(ManagedControllerAccessV1Schema)),
    enrollmentIdentity: z.optional(exactAnswerPart(ManagedMachineEnrollmentIdentityV1Schema)),
    guestActivityRole: z.optional(MachineAccessRoleV1Schema),
    reviewedFacts: z.optional(createManagedConfigurationFactsV1Schema(launch)),
    machineSetup: z.optional(ManagedMachineSetupV1Schema),
    creationState: z.enum(['active', 'canceled']),
    nativeOperationRef: z.optional(exactAnswerPart(z.strictObject({ ...ManagedNativeOperationReferenceV1Schema.shape, value: nativeOperation ?? PluginJsonValueV2Schema }))),
    recovery: z.optional(ManagedRecoveryHintV1Schema),
    bootstrapCredentialRef: z.optional(SharedSavedSecretRefV1Schema),
    /** Successful CLI installation on the retained resource; absence is unknown. */
    bootstrapInstalled: z.optional(z.literal(true)),
    resource: z.optional(exactAnswerPart(z.strictObject({ ...ManagedResourceV1Schema.shape, value: native }))),
    devcontainerChild: z.optional(DevcontainerChildProjectionV1Schema),
    enrolledMachineId: z.optional(id()), desired: SupportedNativeIntentSchema,
    desiredWhen: z.enum(['now', 'after-idle']), desiredAfterMs: z.optional(RetentionV1Schema.def.options[1].def.shape.afterMs),
    archivedAt: z.optional(z.number().check(z.gte(0))),
    hostedLifecycle: z.optional(ManagedHostedLifecycleV1Schema),
    submittedNativeEffect: z.optional(SubmittedNativeEffectV1Schema),
    retention: RetentionV1Schema, wakeOnAcceptedMessage: z.boolean(),
    creationScopeRetention: z.optional(ManagedCreationScopeRetentionV1Schema), observation: z.optional(ProviderObservationV1Schema),
  };
}
export function createManagedMachineV1Schema<Launch extends z.core.$ZodType, Native extends z.core.$ZodType, Operation extends z.core.$ZodType = typeof PluginJsonValueV2Schema>(
  launch: Launch,
  native: Native,
  nativeOperation?: Operation,
) {
  const base = createManagedMachineV1BaseShape(launch, native, nativeOperation);
  return z.strictObject({
    ...base,
    ...managedHomeControlFieldsV1(),
  }).check(z.superRefine((value, context) => {
    if (value.machineSetup && !value.preset && value.controller) {
      context.addIssue({ code: 'custom', path: ['machineSetup'], message: 'Controller setup requires its admitted preset.' });
    }
    if ((value.resource?.devcontainerObservation || value.devcontainerChild) && !value.controller) {
      context.addIssue({ code: 'custom', path: ['controller'], message: 'A local child requires its physical controller.' });
    }
    if (value.devcontainerChild && !managedDevcontainerChildProjectionsEqualV1(value.devcontainerChild,
      deriveManagedDevcontainerChildProjectionV1({ managedMachineId: value.id, controllerMachineId: value.controller?.machineId,
        enrolledMachineId: value.enrolledMachineId, resource: value.resource }))) {
      context.addIssue({ code: 'custom', path: ['devcontainerChild'], message: 'Child relation must project the current enrolled resource and controller.' });
    }
    if (value.allocation === 'bound' && !value.resource) context.addIssue({ code: 'custom', path: ['resource'], message: 'Bound allocation requires native identity.' });
    if (value.resource && (value.resource.contributionRef.pluginId !== value.launch.provider.pluginId
      || value.resource.contributionRef.localId !== value.launch.provider.localId
      || value.resource.schemaVersion !== value.launch.schemaVersion)) {
      context.addIssue({ code: 'custom', path: ['resource'], message: 'Native identity must belong to the reviewed provisioner schema.' });
    }
    if (value.nativeOperationRef && (value.nativeOperationRef.contributionRef.pluginId !== value.launch.provider.pluginId
      || value.nativeOperationRef.contributionRef.localId !== value.launch.provider.localId
      || value.nativeOperationRef.schemaVersion !== value.launch.schemaVersion)) {
      context.addIssue({ code: 'custom', path: ['nativeOperationRef'], message: 'Native operation must belong to the reviewed provisioner schema.' });
    }
    if (value.enrolledMachineId && value.creationState !== 'active') context.addIssue({ code: 'custom', path: ['enrolledMachineId'], message: 'Retired enrollment cannot bind a Machine.' });
    // Omission retains the category-default selection accepted by plan 52.
    // An explicitly resolved duration remains a persisted snapshot.
    if (value.desiredWhen !== 'after-idle' && value.desiredAfterMs !== undefined) context.addIssue({ code: 'custom', path: ['desiredAfterMs'], message: 'An idle duration cannot accompany an immediate intent.' });
    if (value.allocation === 'confirmed-absent' && value.observation?.availability === 'unavailable') context.addIssue({ code: 'custom', path: ['allocation'], message: 'Unavailability is not confirmed absence.' });
  }));
}
/** The established branch retains a Home-readable launch snapshot. */
export const ManagedMachineFullV1Schema = lazyDefinition(() => createManagedMachineV1Schema(PluginJsonValueV2Schema, PluginJsonValueV2Schema));
export type ManagedMachineFullV1 = z.infer<typeof ManagedMachineFullV1Schema>;
/** Legacy raw preset snapshots remain readable as Plain until a normal save seals them. */
export const ManagedMachinePublicFullV1Schema = lazyDefinition(() => createManagedMachineV1Schema(
  PluginJsonValueV2Schema,
  PluginJsonValueV2Schema,
).check(z.superRefine((value, context) => {
  if (value.preset && value.preset.contentEncryptionMode !== 'plain') {
    context.addIssue({ code: 'custom', path: ['preset'], message: 'Encrypted presets require an opaque carrier.' });
  }
})));
export type ManagedMachinePublicFullV1 = z.infer<typeof ManagedMachinePublicFullV1Schema>;

/** Opaque preset setup keeps lifecycle progress without retaining private setup content. */
export const HOSTED_BOOTSTRAP_LOGIN_RETIREMENT = 'hosted-bootstrap-login-retirement';

export const ManagedOpaqueMachineSetupStateV1Schema = lazyDefinition(() => z.strictObject({
  state: z.enum(['pending', 'running', 'succeeded', 'failed', 'skipped']),
  operation: z.optional(z.strictObject({ operationId: id() })),
  settledAtMs: z.optional(z.number().check(z.int(), z.nonnegative())),
  errorCode: z.optional(id()),
}).check(z.superRefine((value, context) => {
  if (value.state !== 'failed' && value.errorCode !== undefined) {
    context.addIssue({ code: 'custom', path: ['errorCode'], message: 'Only failed setup retains an error.' });
  }
})));
export type ManagedOpaqueMachineSetupStateV1 = z.infer<typeof ManagedOpaqueMachineSetupStateV1Schema>;

/**
 * E2EE preset rows retain only server-owned allocation/lifecycle fields. Their
 * private launch, reviewed facts and setup remain inside the preset envelope.
 */
export const ManagedOpaquePresetMachineV1Schema = lazyDefinition(() => {
  const base = createManagedMachineV1BaseShape(PluginJsonValueV2Schema, PluginJsonValueV2Schema);
  const {
    launch: _launch,
    reviewedFacts: _reviewedFacts,
    machineSetup: _machineSetup,
    resource: _resource,
    nativeOperationRef: _nativeOperationRef,
    recovery: _recovery,
    devcontainerChild: _devcontainerChild,
    enrollmentIdentity: _enrollmentIdentity,
    observation: _observation,
    preset,
    ...structural
  } = base;
  return z.strictObject({
    ...structural,
    /** The originating Account can finish sealed Broker enrollment from another App. */
    brokerRentalPending: z.optional(z.literal(true)),
    // Keep the union's absent private leaves readable as `undefined` for
    // structural consumers while rejecting every supplied wire value.
    launch: z.optional(z.never()),
    enrollmentIdentity: z.optional(z.never()),
    reviewedFacts: z.optional(z.never()),
    // Home holds a Broker-funded row's native identity from the Broker receipt; every other opaque row seals it.
    resource: _resource,
    nativeOperationRef: z.optional(z.never()),
    recovery: z.optional(z.never()),
    devcontainerChild: z.optional(z.never()),
    preset: z.nonoptional(preset),
    ...managedHomeControlFieldsV1(),
    machineSetup: z.optional(ManagedOpaqueMachineSetupStateV1Schema),
    observation: z.optional(ManagedOpaquePresetObservationV1Schema),
  }).check(z.superRefine((value, context) => {
    if (value.enrolledMachineId && value.creationState !== 'active') {
      context.addIssue({ code: 'custom', path: ['enrolledMachineId'], message: 'Retired enrollment cannot bind a Machine.' });
    }
    if (value.desiredWhen !== 'after-idle' && value.desiredAfterMs !== undefined) {
      context.addIssue({ code: 'custom', path: ['desiredAfterMs'], message: 'An idle duration cannot accompany an immediate intent.' });
    }
    if (value.allocation === 'confirmed-absent' && value.observation?.availability === 'unavailable') {
      context.addIssue({ code: 'custom', path: ['allocation'], message: 'Unavailability is not confirmed absence.' });
    }
    if (value.resource && value.homeStop !== true) {
      context.addIssue({ code: 'custom', path: ['resource'], message: 'Only a Home-owned funded row carries a public native identity.' });
    }
  }));
});
export type ManagedOpaquePresetMachineV1 = z.infer<typeof ManagedOpaquePresetMachineV1Schema>;

/** A structural Home fact: Home performs or refuses this control itself, so the Account prepares no native effect. */
export function isManagedHomeOwnedControlV1(machine: ManagedMachineV1, actionId: string, input: object): boolean {
  if (machine.homeStop !== true && machine.homePower !== true && machine.homeCreation === undefined) return false;
  return actionId === MANAGED_DELETE_ACTION_ID_V1 || actionId === MANAGED_CANCEL_ACTION_ID_V1 || actionId === MANAGED_POWER_SET_ACTION_ID_V1 && 'intent' in input && (input.intent === 'stop' || input.intent === 'start' || input.intent === 'suspend' || input.intent === 'resume')
    && 'when' in input && input.when === 'now';
}

/** Public rows retain legacy full reads alongside the current opaque preset projection. */
export const ManagedMachineV1Schema = lazyDefinition(() => z.union([
  ManagedMachinePublicFullV1Schema,
  ManagedOpaquePresetMachineV1Schema,
]));
export type ManagedMachineV1 = z.infer<typeof ManagedMachineV1Schema>;

/** Account-local read views may include opened E2EE content; never use this schema for Home responses. */
export const ManagedMachineReadSnapshotV1Schema = lazyDefinition(() => z.union([
  ManagedMachineFullV1Schema,
  ManagedOpaquePresetMachineV1Schema,
]));
export type ManagedMachineReadSnapshotV1 = z.infer<typeof ManagedMachineReadSnapshotV1Schema>;

const BOOTSTRAP_REASON_PREFIX = 'bootstrap.';
const BOOTSTRAP_POLICY_REASON_PREFIX = `${BOOTSTRAP_REASON_PREFIX}policy.` as const;

export function readManagedBootstrapReasonV1(reason?: string): { step: 'bootstrap' | 'policy'; code: string } | undefined {
  if (reason?.startsWith(BOOTSTRAP_POLICY_REASON_PREFIX)) {
    return { step: 'policy', code: reason.slice(BOOTSTRAP_POLICY_REASON_PREFIX.length) };
  }
  if (reason?.startsWith(BOOTSTRAP_REASON_PREFIX)) {
    return { step: 'bootstrap', code: reason.slice(BOOTSTRAP_REASON_PREFIX.length) };
  }
  return undefined;
}

export function formatManagedBootstrapReasonV1(code: string, step: 'bootstrap' | 'policy' = 'bootstrap'): string {
  return `${step === 'policy' ? BOOTSTRAP_POLICY_REASON_PREFIX : BOOTSTRAP_REASON_PREFIX}${code}`;
}

export const VERCEL_RESOURCE_STOPPED_CODE = 'vercel_resource_stopped';
export const VERCEL_BOOTSTRAP_STOPPED_REASON = `${BOOTSTRAP_REASON_PREFIX}${VERCEL_RESOURCE_STOPPED_CODE}` as const;

/** Recovery uses the retained setup failure until a later observation establishes running or absence. */
export function readManagedBootstrapRetryRefusalV1(observation: ManagedMachineReadSnapshotV1['observation']) {
  const reason = readManagedBootstrapReasonV1(observation && 'reason' in observation ? observation.reason : undefined);
  return reason?.step === 'bootstrap' && reason.code === VERCEL_RESOURCE_STOPPED_CODE
    && observation?.availability !== 'absent' && observation?.power !== 'running' ? VERCEL_RESOURCE_STOPPED_CODE : undefined;
}

export function isManagedOpaquePresetMachineV1(machine: ManagedMachineReadSnapshotV1): machine is ManagedOpaquePresetMachineV1 {
  return machine.launch === undefined;
}
export type ManagedControllerV1 = z.infer<typeof ManagedControllerV1Schema>;
export type ValidatedLaunchSnapshotV1 = z.infer<typeof ValidatedLaunchSnapshotV1Schema>;
export type RetainedManagedLaunchSnapshotV1 = z.infer<typeof RetainedManagedLaunchSnapshotV1Schema>;

/** Public creator output never carries the custodian's connection or bootstrap selectors. */
export function redactManagedMachineCredentialReferences(machine: ManagedMachineV1): ManagedMachineV1 {
  if (isManagedOpaquePresetMachineV1(machine)) {
    const { bootstrapCredentialRef: _bootstrap, startRefusal: _refusal, homeCreation, ...publicMachine } = machine;
    // Why it could not be made or started concerns whoever manages it.
    return { ...publicMachine, ...(homeCreation ? { homeCreation: homeCreation.pending ? { pending: true as const } : {} } : {}) };
  }
  const { bootstrapCredentialRef: _bootstrap, ...publicMachine } = machine;
  const { credentials: _credentials, ...launch } = machine.launch;
  const facts = machine.reviewedFacts;
  if (!facts) return { ...publicMachine, launch };
  const { credentials: _factCredentials, ...reviewedLaunch } = facts.launch;
  return { ...publicMachine, launch, reviewedFacts: { ...facts, launch: reviewedLaunch } };
}
