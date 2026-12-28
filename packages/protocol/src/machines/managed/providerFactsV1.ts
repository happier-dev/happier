import * as z from '../../zodRuntimePolicy.js';
import { lazyDefinition } from '../../lazyZodSchema.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { PluginContributionIdentityV1Schema } from '../../plugins/contributionIdentity.js';
import { PluginJsonValueV2Schema } from '../../plugins/contributions/jsonSchema.js';
import { formatSharedSavedSecretRefV1 } from '../../account/settings/savedSecretReferenceV1.js';
import { PluginDeclaredExecutableRefSchema } from '../../plugins/contributions/agentAcpTransport.js';
import { PluginLocalizedStringV2Schema } from '../../plugins/contributions/publicTypes.js';
import { MachineSetupSourceApplyV1Schema } from '../setup/machineSetupSourcesV1.js';
import { projectPluginFailureMessage } from '../../plugins/failureProjection.js';
import {
  MACHINE_PROVISIONER_NATIVE_STDERR_MAX_LENGTH_V1,
  MachineProvisionerNativeCauseV1Schema,
  ManagedNativeOperationReferenceV1Schema,
  ManagedRecoveryHintV1Schema,
  ManagedResourceV1Schema,
  ProviderDeletionNoticeV1Schema,
  type MachineProvisionerNativeCauseV1,
  type ManagedOpaquePresetObservationV1,
  type ProviderDeletionNoticeV1,
  type ProviderObservationV1,
} from './managedResourceDependencyV1.js';
export {
  BillingCapabilitiesV1Schema,
  MACHINE_PROVISIONER_NATIVE_STDERR_MAX_LENGTH_V1,
  MACHINE_PROVISIONER_SIZE_DIMENSIONS_V1,
  MachineProvisionerNativeCauseV1Schema,
  MachineProvisionerSizeV1Schema,
  ManagedNativeOperationReferenceV1Schema,
  ManagedOpaquePresetObservationV1Schema,
  ManagedRecoveryHintV1Schema,
  ManagedResourceV1Schema,
  ProviderDeletionNoticeV1Schema,
  ProviderObservationV1Schema,
  ProviderObservedPowerV1Schema,
  ProviderPriceV1Schema,
  type BillingCapabilitiesV1,
  type MachineProvisionerNativeCauseV1,
  type MachineProvisionerSizeDimensionV1,
  type MachineProvisionerSizeV1,
  type ManagedNativeOperationReferenceV1,
  type ManagedOpaquePresetObservationV1,
  type ManagedResourceV1,
  type ProviderDeletionNoticeV1,
  type ProviderObservationV1,
} from './managedResourceDependencyV1.js';

/** A different credential can prove presence. Its absence is indistinguishable from a hidden resource. */
export function isManagedProviderResourceObservationAuthoritativeV1(
  observation: Pick<ProviderObservationV1, 'availability'>, keyUnchanged: boolean,
): boolean {
  return observation.availability === 'present' || observation.availability === 'absent' && keyUnchanged;
}

const id = () => z.string().check(z.trim(), z.minLength(1));
const instant = () => z.number().check(z.gte(0));
export const SupportedNativeIntentSchema = lazyDefinition(() => z.enum(['start', 'stop', 'suspend', 'resume', 'delete', 'rebuild']));
export const ManagedPowerIntentV1Schema = lazyDefinition(() => z.enum(['start', 'stop', 'suspend', 'resume']));
export type SupportedNativeIntent = z.infer<typeof SupportedNativeIntentSchema>;
/** Native prerequisite facts, shared by discovery and reviewed configuration. */
export const ManagedPrerequisiteV1Schema = lazyDefinition(() => z.strictObject({
  requirement: PluginDeclaredExecutableRefSchema, status: z.enum(['available', 'unavailable', 'unknown']),
  reason: z.optional(id()),
  /** Exact Setup sources for the incumbent plan/review flow; no repair input interpretation. */
  setupSources: z.optional(MachineSetupSourceApplyV1Schema),
  repairAction: z.optional(z.strictObject({ action: asProtocolZod(PluginContributionIdentityV1Schema), input: PluginJsonValueV2Schema })),
}));
/** Observed host resources, not quotas. Omitted facts remain unknown. */
export const ManagedLocalResourceFactsV1Schema = lazyDefinition(() => z.strictObject({
  observedAt: instant(),
  /** Host topology and running guest allocations; neither describes idle CPU. */
  totalCpuCores: z.optional(z.int().check(z.gte(0))),
  allocatedCpuCores: z.optional(z.int().check(z.gte(0))),
  availableCpuCores: z.optional(z.number().check(z.gte(0))),
  availableMemoryBytes: z.optional(z.int().check(z.gte(0))),
  availableDiskBytes: z.optional(z.int().check(z.gte(0))),
}));
import {
  ManagedGuestCliBuildTargetV1Schema,
  type ManagedGuestCliBuildTargetV1,
} from './guestCliBuildTargetV1.js';
export {
  ManagedGuestCliBuildTargetV1Schema,
  type ManagedGuestCliBuildTargetV1,
} from './guestCliBuildTargetV1.js';
/** Observed platform of an existing guest that supports Session holder placement. */
export const ManagedGuestPlatformV1Schema = lazyDefinition(() => z.strictObject({
  ...ManagedGuestCliBuildTargetV1Schema.shape,
  home: z.string().check(z.startsWith('/'), z.refine(value => !value.includes('\0'))),
}));
export type ManagedGuestPlatformV1 = z.infer<typeof ManagedGuestPlatformV1Schema>;
/** Labelled native choices are disclosure, not executable selectors or measured headroom. */
export const ProviderNativeOptionFactsV1Schema = lazyDefinition(() => z.strictObject({
  /** Provider-selected image/host facts; absence supplies no installation target. */
  preparationGuest: z.optional(z.strictObject({ target: ManagedGuestCliBuildTargetV1Schema, remoteHomeDir: id() })),
  /** Observed status for an existing workspace option. It supplies no power authority. */
  workspaceStatus: z.optional(z.enum(['running', 'stopped', 'starting', 'unknown'])),
  size: z.optional(z.strictObject({
    id: id(), title: PluginLocalizedStringV2Schema,
    cpuCores: z.optional(z.number().check(z.gte(0))),
    memoryBytes: z.optional(z.int().check(z.gte(0))),
    diskBytes: z.optional(z.int().check(z.gte(0))),
  })),
  image: z.optional(z.strictObject({
    id: id(), title: PluginLocalizedStringV2Schema,
    description: z.optional(PluginLocalizedStringV2Schema),
    /** Static packaged image/png Resource; the existing Image owner admits and renders its bytes. */
    preview: z.optional(z.strictObject({
      resource: asProtocolZod(PluginContributionIdentityV1Schema),
      accessibilityLabel: z.optional(PluginLocalizedStringV2Schema),
    })),
  })),
  location: z.optional(z.strictObject({
    id: id(), title: PluginLocalizedStringV2Schema,
    /** Native ISO 3166-1 alpha-2 fact, never inferred from a region id or label. */
    countryCode: z.optional(z.string().check(z.regex(/^[A-Z]{2}$/u))),
  })),
  /** A labelled native networking dimension, for example which public addresses a server gets. */
  network: z.optional(z.strictObject({ id: id(), title: PluginLocalizedStringV2Schema })),
  /** A declared native duration fact; executable fields belong to the option's explicit selector assignments. */
  duration: z.optional(z.strictObject({ id: id(), title: PluginLocalizedStringV2Schema, afterMs: instant(),
    /** Optional native idle termination limit; neither duration is an absolute expiry. */
    idleAfterMs: z.optional(z.number().check(z.gt(0))),
  })),
  /** A published monthly rate is not evidence of a native spending cap. */
  monthlyCapStatus: z.optional(z.enum(['none', 'unknown'])),
}));

/** Observation, including an explicit withdrawal, supersedes the reviewed provider rule. */
export function resolveProviderDeletionNoticeV1(input: Readonly<{
  observation?: Pick<ProviderObservationV1, 'deletionNotices'>;
  retentionCapabilities?: Pick<RetentionCapabilitiesV1, 'deletionNotices'>;
}>): ProviderDeletionNoticeV1 | null {
  const notices = input.observation?.deletionNotices ?? input.retentionCapabilities?.deletionNotices ?? [];
  let nearest: ProviderDeletionNoticeV1 | null = null;
  for (const notice of notices) {
    if (nearest === null || notice.at !== undefined && (nearest.at === undefined || notice.at < nearest.at)) {
      nearest = notice;
    }
  }
  return nearest;
}

/** App-open attention and native Stop-time scheduling consume this same lead-time projection. */
export function resolveProviderDeletionReminderV1(input: Readonly<{
  observation?: Pick<ProviderObservationV1, 'deletionNotices'>;
  retentionCapabilities?: Pick<RetentionCapabilitiesV1, 'deletionNotices'>;
  leadTimeMs: number;
  nowMs: number;
}>): Readonly<{ notice: ProviderDeletionNoticeV1 & { at: number }; remindAt: number; due: boolean }> | null {
  const notice = resolveProviderDeletionNoticeV1(input);
  if (notice?.at === undefined) return null;
  const remindAt = notice.at - input.leadTimeMs;
  return { notice: { ...notice, at: notice.at }, remindAt, due: input.nowMs >= remindAt };
}

export const RetentionCapabilitiesV1Schema = lazyDefinition(() => z.strictObject({
  supportedIntents: z.array(SupportedNativeIntentSchema),
  /** Leaf-qualified native Stop effect only; the host's admin owner decides promptless poweroff availability. */
  guestLocalStop: z.optional(z.enum(['poweroff', 'process-exit'])),
  /** Omission is unknown; expiry and supported power operations do not imply this fact. */
  finiteOnly: z.optional(z.boolean()),
  /** Delete leaves the workspace files on the controller; omission says nothing about them. */
  deleteKeepsWorkspace: z.optional(z.boolean()),
  deletionNotices: z.optional(z.array(ProviderDeletionNoticeV1Schema)),
  nativeExpiry: z.optional(z.union([
    z.strictObject({ kind: z.literal('unused'), afterMs: z.number().check(z.gt(0)) }),
    z.strictObject({ kind: z.literal('deadline'), at: instant() }),
  ])),
}));
export const SharedSavedSecretRefV1Schema = lazyDefinition(() => z.strictObject({
  kind: z.literal('shared_resource'), resourceId: id(), resourceRevision: z.optional(z.int().check(z.gte(1))),
}).check(z.superRefine((value, context) => {
  try { formatSharedSavedSecretRefV1(value.resourceId); }
  catch { context.addIssue({ code: 'custom', path: ['resourceId'], message: 'Invalid shared SavedSecret reference.' }); }
})));
/** Diagnostic context only; enrollment still owns actual Home reachability. */
export const ManagedGuestHomeNetworkHintV1Schema = lazyDefinition(() => z.literal('authored_network'));
/** Transport selection only; admitted row custody owns identity and credentials. */
export const ManagedBootstrapNativeCarrierV1Schema = lazyDefinition(() => z.strictObject({
  kind: z.literal('native'),
  transport: z.strictObject({ contributionRef: asProtocolZod(PluginContributionIdentityV1Schema), schemaVersion: z.int().check(z.gt(0)) }),
  homeNetworkHint: z.optional(ManagedGuestHomeNetworkHintV1Schema),
  daemonStartup: z.optional(z.literal('native-process')),
  guestHome: z.optional(z.strictObject({
    homeDir: z.string().check(z.startsWith('/'), z.refine(value => !value.includes('\0'))),
    happyHomeDir: z.string().check(z.startsWith('/'), z.refine(value => !value.includes('\0'))),
    daemonStartup: z.literal('native-process'),
  })),
}));
export const ManagedSshHostKeyEvidenceV1Schema = lazyDefinition(() => z.strictObject({ hostKey: id(), fingerprint: id() }));
export type ManagedSshHostKeyEvidenceV1 = z.infer<typeof ManagedSshHostKeyEvidenceV1Schema>;
export const ManagedBootstrapSshCarrierV1Schema = lazyDefinition(() => z.strictObject({
  kind: z.literal('ssh'), address: id(), user: id(),
  port: z.optional(z.int().check(z.gte(1), z.lte(65535))),
  hostKeyEvidence: z.optional(ManagedSshHostKeyEvidenceV1Schema),
  /** The provider installed the host identity from this resource's retained credential. */
  hostKeySource: z.optional(z.literal('retained-credential')),
  credentialRef: SharedSavedSecretRefV1Schema,
}));
export const ManagedBootstrapCarrierV1Schema = lazyDefinition(() => z.discriminatedUnion('kind', [ManagedBootstrapNativeCarrierV1Schema, ManagedBootstrapSshCarrierV1Schema]));
export type ManagedBootstrapCarrierV1 = z.infer<typeof ManagedBootstrapCarrierV1Schema>;
export { ManagedRefusalCodeV1Schema } from './managedRefusalCodeV1.js';

type NativeCommandFailure = Extract<MachineProvisionerNativeCauseV1, { localCause: 'native_command_failed' }>;

/** Pass stderr only for operations whose output is safe to excerpt. */
export function projectMachineProvisionerGuestCommandFailure(
  input: Readonly<{ command: NativeCommandFailure['command']; exitCode: number | null; stderr?: string | Uint8Array; stderrTruncated?: boolean }>,
): NativeCommandFailure {
  const stderr = (typeof input.stderr === 'string' ? input.stderr : new TextDecoder().decode(input.stderr)).trim();
  // Project the complete retained text before bounding the excerpt.
  const projected = stderr ? projectPluginFailureMessage(stderr) : '';
  return {
    localCause: 'native_command_failed', command: input.command, exitCode: input.exitCode,
    ...(projected ? { stderr: projected.slice(-MACHINE_PROVISIONER_NATIVE_STDERR_MAX_LENGTH_V1) } : {}),
    ...(input.stderrTruncated || projected.length > MACHINE_PROVISIONER_NATIVE_STDERR_MAX_LENGTH_V1 ? { stderrTruncated: true } : {}),
  };
}

/** The prepared launch input is unusable, and this invocation issued no acquisition effect. */
export const MANAGED_PREPARED_INPUT_UNAVAILABLE_V1 = 'prepared_input_unavailable';

/** A successful native reconciliation found no exact match. Availability can still be unknown. */
export const MANAGED_NATIVE_NO_MATCH_V1 = 'native_no_match';

export const AcquireResultV1Schema = lazyDefinition(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('bound'), resource: ManagedResourceV1Schema,
    /** This acquire accepted a native start; transient until the first exact Running observation. */
    startPending: z.optional(z.literal(true)) }),
  z.strictObject({ kind: z.literal('pending'), nativeOperationRef: ManagedNativeOperationReferenceV1Schema, nativeCause: z.optional(MachineProvisionerNativeCauseV1Schema) }),
  z.strictObject({ kind: z.literal('unknown'), recovery: ManagedRecoveryHintV1Schema, nativeCause: z.optional(MachineProvisionerNativeCauseV1Schema) }),
  // Providers own definite pre-effect refusal codes, as they do for power and Delete.
  z.strictObject({ kind: z.literal('rejected'), code: id(), nativeCause: z.optional(MachineProvisionerNativeCauseV1Schema) }),
]));
export type RetentionCapabilitiesV1 = z.infer<typeof RetentionCapabilitiesV1Schema>;

/** Drops provider-private diagnostics before an opaque preset report reaches Home. */
export function projectManagedOpaquePresetObservationV1(
  observation: ProviderObservationV1 | undefined,
): ManagedOpaquePresetObservationV1 | undefined {
  if (!observation) return undefined;
  return {
    observedAt: observation.observedAt,
    availability: observation.availability,
    ...(observation.power === undefined ? {} : { power: observation.power }),
    ...(observation.storage === undefined ? {} : { storage: observation.storage }),
  };
}
export type AcquireResultV1 = z.infer<typeof AcquireResultV1Schema>;
export type ManagedPrerequisiteV1 = z.infer<typeof ManagedPrerequisiteV1Schema>;
export type ManagedLocalResourceFactsV1 = z.infer<typeof ManagedLocalResourceFactsV1Schema>;
export type ProviderNativeOptionFactsV1 = z.infer<typeof ProviderNativeOptionFactsV1Schema>;
