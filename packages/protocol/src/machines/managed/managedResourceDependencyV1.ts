import { exactAnswerPart } from '../../json/storedReadSchema.js';
import * as z from '../../zodRuntimePolicy.js';
import { lazyDefinition, lazyZodSchema } from '../../lazyZodSchema.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { PluginContributionIdentityV1Schema } from '../../plugins/contributionIdentity.js';
import { PluginJsonValueV2Schema } from '../../plugins/contributions/jsonSchema.js';
import { PluginLocalizedStringV2Schema } from '../../plugins/contributions/publicTypes.js';
import { DevcontainerNativeObservationV1Schema } from './devcontainerV1.js';
import { ActionInputIssueSchema } from '../../actions/executor/actionInputValidation.js';
import { HomeEnrollmentCarrierFailureV1Schema } from '../../ssh/commandFailure.js';
import { ActionFailureCauseV1Schema } from '../../actions/actionFailureCauseV1.js';
import { providerAmountFieldsV1 } from '../../common/providerAmountV1.js';

const id = () => z.string().check(z.trim(), z.minLength(1));
const instant = () => z.number().check(z.gte(0));

export const ProviderPriceV1Schema = lazyDefinition(() => z.strictObject({
  label: z.optional(PluginLocalizedStringV2Schema),
  ...providerAmountFieldsV1(), source: id(), observedAt: instant(),
}));
export const MACHINE_PROVISIONER_SIZE_DIMENSIONS_V1 = ['cpuCores', 'memoryBytes', 'diskBytes'] as const;
export type MachineProvisionerSizeDimensionV1 = typeof MACHINE_PROVISIONER_SIZE_DIMENSIONS_V1[number];
/** Physical dimensions shared by creation disclosure, resize and native observation. */
export const MachineProvisionerSizeV1Schema = lazyDefinition(() => z.strictObject({
  cpuCores: z.optional(z.number().check(z.gt(0))),
  memoryBytes: z.optional(z.int().check(z.gt(0))),
  diskBytes: z.optional(z.int().check(z.gt(0))),
}).check(z.refine(value => MACHINE_PROVISIONER_SIZE_DIMENSIONS_V1.some(dimension => value[dimension] !== undefined))));
export type MachineProvisionerSizeV1 = z.infer<typeof MachineProvisionerSizeV1Schema>;

export const BillingCapabilitiesV1Schema = lazyDefinition(() => z.strictObject({
  location: z.enum(['local', 'cloud', 'unknown']),
  /** Compute charges while parked; retained storage is described separately by storageCharges. */
  stoppedBilling: z.enum(['billed', 'not-billed', 'unknown']),
  storageCharges: z.optional(z.array(ProviderPriceV1Schema)),
}));
/** Native deletion evidence only. afterMs 0 means deletion on Stop; an omitted date never guesses a Stop time. */
export const ProviderDeletionNoticeV1Schema = lazyDefinition(() => z.strictObject({
  kind: z.literal('stopped-storage'), at: z.optional(instant()),
  rule: z.strictObject({ kind: z.literal('after-stop'), afterMs: z.number().check(z.gte(0)) }),
  consequence: z.literal('disk-deleted'),
}));
export type ProviderDeletionNoticeV1 = z.infer<typeof ProviderDeletionNoticeV1Schema>;

/** Lifecycle facts which remain useful to Home without disclosing a native provider payload. */
export const ProviderObservedPowerV1Schema = lazyDefinition(() => z.enum(['running', 'stopped', 'suspended', 'unknown']));

function providerObservationLifecycleFieldsV1() {
  return {
    observedAt: instant(),
    availability: z.enum(['present', 'absent', 'unavailable']),
    power: z.optional(ProviderObservedPowerV1Schema),
    storage: z.optional(z.enum(['retained', 'lost', 'unknown'])),
  };
}

function hasConsistentProviderObservationLifecycleV1(value: Readonly<{ availability: string; power?: string }>): boolean {
  return value.availability === 'present' || value.power === undefined || value.power === 'unknown';
}

/** Opaque preset rows disclose only lifecycle state; native diagnostics stay sealed with the preset snapshot. */
export const ManagedOpaquePresetObservationV1Schema = lazyDefinition(() => z.strictObject({
  ...providerObservationLifecycleFieldsV1(),
}).check(z.superRefine((value, context) => {
  if (!hasConsistentProviderObservationLifecycleV1(value)) {
    context.addIssue({ code: 'custom', path: ['power'], message: 'Unavailable resources cannot confirm power.' });
  }
})));

export const ProviderObservationV1Schema = lazyDefinition(() => z.strictObject({
  ...providerObservationLifecycleFieldsV1(),
  billing: z.optional(BillingCapabilitiesV1Schema),
  prices: z.optional(z.array(ProviderPriceV1Schema)),
  size: z.optional(MachineProvisionerSizeV1Schema),
  nativeExpiry: z.optional(instant()),
  deletionNotices: z.optional(z.array(ProviderDeletionNoticeV1Schema)),
  reason: z.optional(id()),
  nativeCause: z.optional(MachineProvisionerNativeCauseV1Schema),
  carrierFailure: z.optional(HomeEnrollmentCarrierFailureV1Schema),
}).check(z.superRefine((value, context) => {
  if (!hasConsistentProviderObservationLifecycleV1(value)) {
    context.addIssue({ code: 'custom', path: ['power'], message: 'Unavailable resources cannot confirm power.' });
  }
})));

export const ManagedResourceV1Schema = lazyDefinition(() => z.strictObject({
  contributionRef: asProtocolZod(PluginContributionIdentityV1Schema),
  schemaVersion: z.int().check(z.gt(0)), value: PluginJsonValueV2Schema,
  /** Set only by the creating provider; retained with the bound resource through enrollment/recovery. */
  origin: z.optional(z.literal('created')),
  devcontainerObservation: z.optional(DevcontainerNativeObservationV1Schema),
}));

export const ManagedNativeOperationReferenceV1Schema = lazyDefinition(() => z.strictObject({ contributionRef: asProtocolZod(PluginContributionIdentityV1Schema), schemaVersion: z.int().check(z.gt(0)), value: PluginJsonValueV2Schema }));
// Native stderr is a diagnostic excerpt bounded to the existing Action-operation
// error-text envelope (10,000 characters), after the canonical privacy projection.
export const MACHINE_PROVISIONER_NATIVE_STDERR_MAX_LENGTH_V1 = 10_000;
/** Native failure facts; process stderr must pass the canonical privacy projection. */
// REST v1 CreateServerRequest field vocabulary (docs.hetzner.cloud/cloud.spec.json,
// inspected 2026-10-26). Closed names prevent reflected input from becoming diagnostics.
const nativeRejectedFields = ['name', 'location', 'server_type', 'start_after_create', 'image', 'placement_group',
  'ssh_keys', 'volumes', 'networks', 'firewalls', 'user_data', 'labels', 'automount', 'public_net'] as const;
export const MachineProvisionerNativeCauseV1Schema = lazyDefinition(() => z.union([
  z.strictObject({ localCause: z.literal('plugin_action_input_schema_invalid'),
    action: asProtocolZod(PluginContributionIdentityV1Schema),
    issues: z.array(z.pick(ActionInputIssueSchema, { path: true, code: true })),
  }),
  z.strictObject({ localCause: z.literal('devcontainer_config_unreadable'),
    location: z.optional(z.strictObject({ line: z.int().check(z.positive()), column: z.int().check(z.positive()) })),
  }),
  z.strictObject({ localCause: z.literal('ssh_keyscan_failed'), resultClass: z.enum(['empty', 'invalid', 'command_failed', 'spawn_failed']) }),
  z.strictObject({ localCause: z.literal('native_command_failed'), command: z.enum(['start', 'restart', 'stop', 'create', 'run', 'up', 'edit', 'update', 'delete']),
    exitCode: z.nullable(z.int()),
    failureCause: z.optional(ActionFailureCauseV1Schema),
    stderr: z.optional(z.string().check(z.minLength(1), z.maxLength(MACHINE_PROVISIONER_NATIVE_STDERR_MAX_LENGTH_V1))),
    stderrTruncated: z.optional(z.literal(true)),
  }),
  z.strictObject({ localCause: z.enum(['native_options_changed', 'native_ssh_network_unavailable', 'native_route_unavailable', 'native_lease_ended', 'native_macos_vm_limit_reached']) }),
  z.strictObject({ localCause: z.literal('native_route_not_found'),
    route: z.enum(['inspect', 'run', 'stop', 'delete', 'pull', 'configure']), httpStatus: z.literal(404) }),
  z.strictObject({ localCause: z.enum(['native_configure_refused', 'native_delete_refused']), httpStatus: z.literal(400) }),
  z.strictObject({ httpStatusClass: z.enum(['3xx', '4xx', '5xx', 'other']), code: z.optional(z.enum([
    'json_error', 'unauthorized', 'forbidden', 'maintenance', 'resource_limit_exceeded', 'not_found',
    'method_not_allowed', 'uniqueness_error', 'conflict', 'deprecated_api_endpoint', 'resource_unavailable',
    'invalid_input', 'service_error', 'unsupported_error', 'locked', 'protected', 'rate_limit_exceeded',
    'server_error', 'bad_gateway', 'unavailable', 'timeout', 'placement_error',
    'bad_request', 'unprocessable_entity', 'too_many_requests',
    'unknown', 'insufficient_capacity', 'volume_placement_capacity', 'name_taken',
  ])), fields: z.optional(z.array(z.enum(nativeRejectedFields)).check(z.maxLength(nativeRejectedFields.length)))
  }).check(z.refine(value => value.fields === undefined || value.code === 'invalid_input' || value.code === 'uniqueness_error')),
  z.strictObject({ grpcStatusCode: z.union([
    z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6), z.literal(7), z.literal(8),
    z.literal(9), z.literal(10), z.literal(11), z.literal(12), z.literal(13), z.literal(14), z.literal(15), z.literal(16),
  ]) }),
  z.strictObject({ sdkError: z.enum(['AlreadyExistsError', 'NotFoundError', 'InvalidError', 'ResourceExhaustedError',
    'TimeoutError', 'SandboxTimeoutError', 'InternalFailure', 'ExecutionError', 'RemoteError', 'ConflictError', 'ClientClosedError']) }),
]));
export type MachineProvisionerNativeCauseV1 = z.infer<typeof MachineProvisionerNativeCauseV1Schema>;

export const ManagedRecoveryHintV1Schema = lazyDefinition(() => z.strictObject({ reference: id(), reason: id(), consoleUrl: z.optional(z.url().check(z.refine((value) => { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password; }))) }));

export type BillingCapabilitiesV1 = z.infer<typeof BillingCapabilitiesV1Schema>;

export type ManagedOpaquePresetObservationV1 = z.infer<typeof ManagedOpaquePresetObservationV1Schema>;
export type ProviderObservationV1 = z.infer<typeof ProviderObservationV1Schema>;

export type ManagedResourceV1 = z.infer<typeof ManagedResourceV1Schema>;
export type ManagedNativeOperationReferenceV1 = z.infer<typeof ManagedNativeOperationReferenceV1Schema>;

const ManagedControllerShapeV1Schema = lazyDefinition(() => z.strictObject({
  machineId: id(), installationId: id(),
}));
export const ManagedControllerV1Schema = exactAnswerPart(ManagedControllerShapeV1Schema);

/** Lifecycle and custody fields shared by Machine records and removal reviews. */
export function managedResourceLifecycleFieldsV1() {
  return {
    id: id(),
    homeId: id(),
    custodianAccountId: id(),
    intentRevision: z.int().check(z.gte(0)),
    controller: z.optional(ManagedControllerV1Schema),
    allocation: z.enum(['unsubmitted', 'may-exist', 'bound', 'confirmed-absent']),
    cleanup: z.optional(z.strictObject({ disposition: z.enum(['pending', 'unavailable']), reason: id() })),
  };
}

function managedResourceDependencySchema(reviewAnswer: boolean) {
  const { id: managedId, ...fields } = managedResourceLifecycleFieldsV1();
  const lifecycle = reviewAnswer ? { ...fields, controller: z.optional(ManagedControllerShapeV1Schema) } : fields;
  return z.union([
    z.strictObject({
      managedId,
      ...lifecycle,
      provider: asProtocolZod(PluginContributionIdentityV1Schema),
      resource: z.optional(reviewAnswer ? exactAnswerPart(ManagedResourceV1Schema) : ManagedResourceV1Schema),
      nativeOperationRef: z.optional(reviewAnswer ? exactAnswerPart(ManagedNativeOperationReferenceV1Schema) : ManagedNativeOperationReferenceV1Schema),
      recovery: z.optional(reviewAnswer ? exactAnswerPart(ManagedRecoveryHintV1Schema) : ManagedRecoveryHintV1Schema),
      observation: z.optional(ProviderObservationV1Schema),
    }),
    z.strictObject({
      managedId,
      ...lifecycle,
      opaquePreset: z.literal(true),
      observation: z.optional(ManagedOpaquePresetObservationV1Schema),
    }),
  ]);
}

/** Recovery facts only. Launch choices and captured credentials stay off the wire. */
export const ManagedResourceDependencyV1Schema = lazyZodSchema(() => managedResourceDependencySchema(false));

/** The CLI sends back the full provider resource, native operation reference and recovery hint during review. */
export const ManagedResourceDependencyReviewV1Schema = lazyZodSchema(() => managedResourceDependencySchema(true));
