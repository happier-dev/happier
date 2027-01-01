import { z } from '../zodRuntimePolicy.js';

import { lazyZodSchema } from '../lazyZodSchema.js';
import { sameStrictJsonValue, StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { createStoredReadSchema, defineStoredReadProjection } from '../json/storedReadSchema.js';
import { RequesterAccountKeyProofV1Schema } from '../crypto/accountKeyProofCreationV1.js';
import { verifyRequesterAccountKeyProofV1, type AccountProofKeysV1 } from '../crypto/accountKeyProofV1.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { ED25519_PUBLIC_KEY_BYTES, ED25519_SIGNATURE_BYTES, verifyEd25519Signature } from '../crypto/ed25519.js';
import { decodeCanonicalBase64UrlFixedLength } from './peer/mediation/strictBase64Url.js';
import { canonicalMachineInstallationKeySchema, MachineInstallationKeyFingerprintV1Schema, MachineInstallationPublicKeySchema } from './identity/installationKeySchemas.js';
import { MachineOwnerShareStatementEnvelopeV1Schema } from './machineOwnerShareStatementSchemaV1.js';
import { CliUpdateFactsSchema } from './cliUpdateFacts.js';
import { MachineDaemonPublicReleaseChannelLabelSchema, MachineDaemonStartupSourceSchema } from './ownership/daemonOwnership.js';
import { IrohEndpointDescriptorV1Schema } from '../connectivity/iroh/endpointDescriptorV1.js';
import { LocalServiceMachineSummaryV1Schema } from '../local/services/inventory/v1.js';
import { WindowsRemoteSessionLaunchModeSchema } from '../sessions/metadata/windowsRemoteSessionLaunchMode.js';
import { WorkspaceSyncRuntimeEventV1Schema as MachinePublishedWorkspaceSyncV1Schema } from '../sessions/control/handoff/workspaceSyncSchemas.js';
import { PeerLoopbackEndpointCandidateV1Schema } from './peer/mediation/loopbackEndpointV1.js';
import { MachineFinitePolicyV1Schema } from './machineFinitePolicyV1.js';
import { MachineAgentIsolationPolicyV1Schema, MachineAgentIsolationStatusV1Schema } from './agentIsolationV1.js';
import { MachineAdminAccessV1Schema, MachineAdminAccessObservationV1Schema, StoredMachineAdminAccessObservationV1Schema } from './adminAccessV1.js';
import { MachineResourcesPolicyV1Schema } from './resources/machineResourcesPolicyV1.js';
import { MachinePublishedMachineRolesV1Schema, MachineRolesPolicyV1Schema } from './roles/machineRolesV1.js';
import { MachineIsolationPolicyV1Schema, MachineIsolationV1Schema } from './machineIsolationV1.js';
import { MachinePublishedResourceSummaryV1Schema } from './resources/machineResourceSummaryV1.js';
import { MachineSetupObservationV1Schema } from './setup/machineSetupObservationV1.js';
import { MachineSetupDesiredV1Schema } from './setup/machineSetupSourcesV1.js';
import { MachineServiceWatchesV1Schema } from './machineServiceWatchesV1.js';
import { AccessProviderSelectionV1Schema } from '../plugins/contributions/accessProviders.js';
import { MachineReachabilityPostureV1Schema, MachineReachabilityObservationV1Schema } from './reachability/machineReachabilityPostureV1.js';
import { DevcontainerChildProjectionV1Schema, managedDevcontainerChildProjectionsEqualV1, type DevcontainerChildProjectionV1 } from './managed/devcontainerV1.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import {
  getOrganizationPolicyDisplaySupportUrl, getOrganizationPolicyLimits, getOrganizationPolicyLockedFields,
  ORGANIZATION_POLICY_LOCKED_FIELDS, OrganizationPolicyLimitsV3Schema, type OrganizationPolicyLoadResult,
} from '../organizationPolicy/organizationPolicyV1.js';

import { DeploymentAppMachineBindingV1Schema } from '../deployments/deploymentTelemetryV1.js';
export { DeploymentAppMachineBindingV1Schema, type DeploymentAppMachineBindingV1 } from '../deployments/deploymentTelemetryV1.js';

const IrohEndpointProofV1Schema = z.union([
  RequesterAccountKeyProofV1Schema,
  z.strictObject({ installationSignature: canonicalMachineInstallationKeySchema(ED25519_SIGNATURE_BYTES) }),
]);
type MachineEndpointFactsV1 = Readonly<{ accountId: string; machineId: string; endpointId: string }>;

export const machineEndpointStatementV1 = (facts: MachineEndpointFactsV1) => ({ purpose: 'machine_iroh_endpoint', ...facts });

export const machineInstallationEndpointSigningInputV1 = (facts: MachineEndpointFactsV1) =>
  new TextEncoder().encode(createCanonicalJsonSigningInput({
    domain: 'happier:machine-iroh-endpoint:installation:v1', statement: machineEndpointStatementV1(facts),
  }));

/** Read the installation key only from the destination Account's verified Machine binding. */
export function verifyMachineEndpointProofV1(input: Readonly<{
  facts: MachineEndpointFactsV1;
  proof: z.infer<typeof IrohEndpointProofV1Schema> | undefined;
  accountKeys: AccountProofKeysV1;
  readInstallationPublicKey(): string | null | undefined;
}>): boolean {
  const { facts, proof } = input;
  if (proof && 'installationSignature' in proof) {
    const encodedKey = input.readInstallationPublicKey();
    const key = encodedKey && decodeCanonicalBase64UrlFixedLength(encodedKey, ED25519_PUBLIC_KEY_BYTES);
    const signature = decodeCanonicalBase64UrlFixedLength(proof.installationSignature, ED25519_SIGNATURE_BYTES);
    return Boolean(key && signature && verifyEd25519Signature(machineInstallationEndpointSigningInputV1(facts), signature, key));
  }
  return verifyRequesterAccountKeyProofV1({ request: machineEndpointStatementV1(facts), proof, accepts: input.accountKeys });
}

const OptionalIrohEndpointProofV1Schema = defineStoredReadProjection(
  z.optional(IrohEndpointProofV1Schema),
  () => z.catch(z.optional(IrohEndpointProofV1Schema), undefined),
);

/** Install facts only: paths, sign-in and launch admission remain private/demanded reads. */
export const MachinePublishedAgentInventoryV1Schema = lazyZodSchema(() => z.strictObject({
  checkedAt: z.number().check(z.int(), z.nonnegative()),
  installedAgentIds: z.array(z.string().check(z.minLength(1))),
}));

/** Machine-wide display facts from the same process snapshot that admits launches. */
export const OrganizationPolicyMachineSummaryV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('unmanaged') }),
  z.strictObject({ status: z.literal('invalid') }),
  z.strictObject({
    status: z.literal('managed'),
    organization: z.string().check(z.minLength(1)),
    supportUrl: z.optional(z.url().check(z.refine(value => {
      const url = new URL(value);
      return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password && !url.search && !url.hash;
    }))),
    lockedFields: z.array(z.enum(ORGANIZATION_POLICY_LOCKED_FIELDS)),
    limits: z.optional(OrganizationPolicyLimitsV3Schema),
  }),
]));
export type OrganizationPolicyMachineSummaryV1 = z.infer<typeof OrganizationPolicyMachineSummaryV1Schema>;

export function projectOrganizationPolicyMachineSummaryV1(result: OrganizationPolicyLoadResult): OrganizationPolicyMachineSummaryV1 {
  if (result.status === 'absent') return { status: 'unmanaged' };
  if (result.status === 'invalid') return { status: 'invalid' };
  const supportUrl = getOrganizationPolicyDisplaySupportUrl(result);
  const limits = getOrganizationPolicyLimits(result);
  return {
    status: 'managed', organization: result.policy.organization, lockedFields: getOrganizationPolicyLockedFields(result),
    ...(supportUrl ? { supportUrl } : {}), ...(limits === undefined ? {} : { limits }),
  };
}

/** One share-wide projection: neither owner nor recipient receives private work here. */
export const MachinePublishedMetadataV1Schema = lazyZodSchema(() => z.strictObject({
  setup: z.optional(MachineSetupDesiredV1Schema),
  ownerShareStatement: z.optional(MachineOwnerShareStatementEnvelopeV1Schema),
  devcontainerChild: z.optional(DevcontainerChildProjectionV1Schema),
  deploymentApp: z.optional(DeploymentAppMachineBindingV1Schema),
  finitePolicyV1: z.optional(MachineFinitePolicyV1Schema),
  agentIsolation: z.optional(MachineAgentIsolationPolicyV1Schema),
  adminAccess: z.optional(MachineAdminAccessV1Schema),
  resourcesPolicyV1: z.optional(MachineResourcesPolicyV1Schema),
  rolesV1: z.optional(MachineRolesPolicyV1Schema),
  isolationPolicyV1: z.optional(MachineIsolationPolicyV1Schema),
  isolationV1: z.optional(MachineIsolationV1Schema),
  serviceWatchesV1: z.optional(MachineServiceWatchesV1Schema),
  reachabilityPosture: z.optional(MachineReachabilityPostureV1Schema),
  accessProviderSelections: z.optional(z.array(AccessProviderSelectionV1Schema)),
  /** The daemon confirmed that its bound Home runs on the same computer. Absence means unknown. */
  hostsHome: z.optional(z.boolean()),
  host: z.string(),
  platform: z.string(),
  happyCliVersion: z.string(),
  homeDir: z.string(),
  happyHomeDir: z.string(),
  happyLibDir: z.optional(z.string()),
  username: z.optional(z.string()),
  arch: z.optional(z.string()),
  displayName: z.optional(z.string()),
  organizationPolicySummaryV1: z.optional(OrganizationPolicyMachineSummaryV1Schema),
  windowsRemoteSessionLaunchMode: z.optional(WindowsRemoteSessionLaunchModeSchema),
  windowsRemoteSessionConsole: z.optional(z.enum(['hidden', 'visible'])),
  daemonTerminalSessionAttachSupported: z.optional(z.boolean()),
  daemonSessionGoalControlsSupported: z.optional(z.boolean()),
  /** The daemon's own installation keys in its E2EE content, so a reader need not take Home's word for them. */
  installationPublicKey: z.optional(MachineInstallationPublicKeySchema),
  installationXWingKeyFingerprint: z.optional(MachineInstallationKeyFingerprintV1Schema),
  daemonLastKnownStatus: z.optional(z.enum(['running', 'shutting-down'])),
  daemonLastKnownPid: z.optional(z.number()),
  shutdownRequestedAt: z.optional(z.number()),
  shutdownSource: z.optional(z.enum(['happy-app', 'happy-cli', 'os-signal', 'unknown'])),
  cliUpdate: z.optional(CliUpdateFactsSchema),
  agentInventory: z.optional(MachinePublishedAgentInventoryV1Schema),
  keptDueAtMs: z.optional(z.nullable(z.number().check(z.int(), z.nonnegative()))),
}));

/** Closed presentation facts only; each client owns localized recovery copy. */
export const MachinePublishedTransferListenerDiagnosticV1Schema = lazyZodSchema(() => z.strictObject({
  code: z.literal('tailscale_operator_authorization_refused'),
  retryable: z.literal(false),
}));
export type MachinePublishedTransferListenerDiagnosticV1 = z.infer<typeof MachinePublishedTransferListenerDiagnosticV1Schema>;

export const MachinePublishedTransferListenerV1Schema = lazyZodSchema(() => z.strictObject({
  enabled: z.boolean(), configured: z.boolean(), active: z.boolean(), available: z.optional(z.boolean()),
  diagnostic: z.optional(MachinePublishedTransferListenerDiagnosticV1Schema),
}));

export const MachinePublishedTransferRuntimeV1Schema = lazyZodSchema(() => z.strictObject({
  supported: z.strictObject({ import: z.boolean(), export: z.boolean() }),
  listenerClasses: z.strictObject({
    loopback_http: MachinePublishedTransferListenerV1Schema,
    tailscale_serve_https: MachinePublishedTransferListenerV1Schema,
  }),
  lifecycle: z.strictObject({ mode: z.literal('lazy_idle_shutdown'), version: z.literal(1) }),
}));

export { MachinePublishedWorkspaceSyncV1Schema };

const PeerFlowSchema = lazyZodSchema(() => z.strictObject({ active: z.boolean() }));

/** Counts of the Machine's observed managed-service rows, independent of dev-server inventory. */
export const MachineManagedServicesSummaryV1Schema = z.strictObject({
  running: z.number().check(z.int(), z.nonnegative()),
  failing: z.number().check(z.int(), z.nonnegative()),
});
export type MachineManagedServicesSummaryV1 = z.infer<typeof MachineManagedServicesSummaryV1Schema>;

// Share-wide presentation carries only the startup disposition, never account or source identifiers.
export const MachinePublishedQuotaAutomationStatusV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('partial'), reason: z.literal('invalid_local_usage_source') }),
  z.strictObject({
    status: z.literal('unavailable'),
    reason: z.enum(['account_settings_unavailable', 'usage_hydration_failed', 'quota_start_failed']),
  }),
]));
export type MachinePublishedQuotaAutomationStatusV1 = z.infer<typeof MachinePublishedQuotaAutomationStatusV1Schema>;

export const MachinePublishedDaemonStateV1Schema = lazyZodSchema(() => z.strictObject({
  status: z.string(),
  setup: z.optional(MachineSetupObservationV1Schema),
  agentIsolation: z.optional(MachineAgentIsolationStatusV1Schema),
  adminAccess: z.optional(MachineAdminAccessObservationV1Schema),
  reachability: z.optional(MachineReachabilityObservationV1Schema),
  pid: z.optional(z.number()),
  providerSettingsV1: z.optional(z.record(z.string(), StrictJsonValueSchema)),
  providerSettingsSourceV1: z.optional(z.strictObject({
    pid: z.number().check(z.int(), z.positive()),
    cliVersion: z.string(),
    startedAt: z.number(),
  })),
  httpPort: z.optional(z.number()),
  startedAt: z.optional(z.number()),
  runtimeId: z.optional(z.string()),
  contributionRegistryProjectionRevision: z.optional(z.number().check(z.int(), z.nonnegative())),
  cliVersion: z.optional(z.string()),
  startedWithCliVersion: z.optional(z.string()),
  publicReleaseChannel: z.optional(MachineDaemonPublicReleaseChannelLabelSchema),
  startupSource: z.optional(MachineDaemonStartupSourceSchema),
  serviceManaged: z.optional(z.boolean()),
  serviceLabel: z.optional(z.string()),
  daemonPendingSessionActivationSupported: z.optional(z.boolean()),
  shutdownRequestedAt: z.optional(z.number()),
  shutdownSource: z.optional(z.string()),
  transfer: z.optional(MachinePublishedTransferRuntimeV1Schema),
  peerMediation: z.optional(z.strictObject({
    loopback: z.optional(z.strictObject({
      endpoint: z.optional(PeerLoopbackEndpointCandidateV1Schema),
      flows: z.optional(z.strictObject({
        machine_rpc: z.optional(PeerFlowSchema),
        live_stream: z.optional(PeerFlowSchema),
        tcp_tunnel: z.optional(PeerFlowSchema),
        voice_media: z.optional(PeerFlowSchema),
      })),
    })),
    iroh: z.optional(z.strictObject({
      endpoint: IrohEndpointDescriptorV1Schema,
      endpointProof: OptionalIrohEndpointProofV1Schema,
    })),
  })),
  workspaceSync: z.optional(MachinePublishedWorkspaceSyncV1Schema),
  localServices: z.optional(LocalServiceMachineSummaryV1Schema),
  managedServices: z.optional(MachineManagedServicesSummaryV1Schema),
  keptDueAtMs: z.optional(z.nullable(z.number().check(z.int(), z.nonnegative()))),
  resources: z.optional(MachinePublishedResourceSummaryV1Schema),
  machineRoles: z.optional(MachinePublishedMachineRolesV1Schema),
  quotaAutomation: z.optional(MachinePublishedQuotaAutomationStatusV1Schema),
}));

/** Persistence readers discard additive/retired fields; these are not disclosure proofs. */
export const StoredMachinePublishedMetadataV1Schema = lazyZodSchema(() => z.extend(createStoredReadSchema(MachinePublishedMetadataV1Schema), {
  // A malformed owner statement never grants access or hides the rest of the Machine's metadata.
  ownerShareStatement: z.catch(MachinePublishedMetadataV1Schema.shape.ownerShareStatement, undefined),
  hostsHome: z.catch(MachinePublishedMetadataV1Schema.shape.hostsHome, undefined),
  // The released UI treats a malformed optional update projection as absent.
  cliUpdate: z.catch(z.optional(createStoredReadSchema(CliUpdateFactsSchema)), undefined),
  agentInventory: z.catch(z.optional(createStoredReadSchema(MachinePublishedAgentInventoryV1Schema)), undefined),
  keptDueAtMs: z.catch(MachinePublishedMetadataV1Schema.shape.keptDueAtMs, undefined),
  organizationPolicySummaryV1: z.catch(z.optional(OrganizationPolicyMachineSummaryV1Schema), undefined),
}));
export const StoredMachinePublishedDaemonStateV1Schema = lazyZodSchema(() => z.extend(createStoredReadSchema(MachinePublishedDaemonStateV1Schema), {
  adminAccess: z.optional(StoredMachineAdminAccessObservationV1Schema),
  agentIsolation: z.catch(z.optional(createStoredReadSchema(MachineAgentIsolationStatusV1Schema)), undefined),
  // Optional service presentation failures cannot erase unrelated daemon facts.
  localServices: z.catch(z.optional(createStoredReadSchema(LocalServiceMachineSummaryV1Schema)), undefined),
  managedServices: z.catch(z.optional(createStoredReadSchema(MachineManagedServicesSummaryV1Schema)), undefined),
  keptDueAtMs: z.catch(MachinePublishedDaemonStateV1Schema.shape.keptDueAtMs, undefined),
  machineRoles: z.catch(z.optional(createStoredReadSchema(MachinePublishedMachineRolesV1Schema)), undefined),
  quotaAutomation: z.catch(z.optional(MachinePublishedQuotaAutomationStatusV1Schema), undefined),
}));

export type MachinePublishedMetadataV1 = z.infer<typeof MachinePublishedMetadataV1Schema>;
export type MachinePublishedDaemonStateV1 = z.infer<typeof MachinePublishedDaemonStateV1Schema>;

/** The retained-row publication, never a client-written blob claim, owns child identity. */
export function projectMachinePublishedMetadataFromRowV1(
  metadata: MachinePublishedMetadataV1 | null,
  devcontainerChild: DevcontainerChildProjectionV1 | null | undefined,
): MachinePublishedMetadataV1 | null {
  if (metadata === null) return null;
  if (devcontainerChild === undefined && metadata.devcontainerChild !== undefined) {
    throw Object.assign(new Error('Machine child authority is unavailable'), { code: 'machine_unavailable' });
  }
  if (devcontainerChild != null) devcontainerChild = DevcontainerChildProjectionV1Schema.parse(devcontainerChild);
  if (managedDevcontainerChildProjectionsEqualV1(metadata.devcontainerChild, devcontainerChild ?? undefined)) return metadata;
  const { devcontainerChild: _claimedChild, ...fields } = metadata;
  return devcontainerChild ? { ...fields, devcontainerChild } : fields;
}

function hasCanonicalPublishedShape(value: unknown, projection: unknown): boolean {
  if (value === projection) return true;
  if (Array.isArray(value) || Array.isArray(projection)) {
    return Array.isArray(value) && Array.isArray(projection)
      && value.length === projection.length
      && value.every((entry, index) => hasCanonicalPublishedShape(entry, projection[index]));
  }
  if (!value || !projection || typeof value !== 'object' || typeof projection !== 'object') return false;
  const record = value as Readonly<Record<string, unknown>>;
  const projectedRecord = projection as Readonly<Record<string, unknown>>;
  const keys = Object.keys(record);
  return keys.length === Object.keys(projectedRecord).length
    && keys.every((key) => Object.prototype.hasOwnProperty.call(projectedRecord, key)
      && hasCanonicalPublishedShape(record[key], projectedRecord[key]));
}

/** Call only with the entire opened blobs, before any tolerant read projection. */
export function isMachinePublishedContentSafeV1(input: Readonly<{
  metadata: unknown;
  daemonState: unknown | null;
}>): boolean {
  const metadata = MachinePublishedMetadataV1Schema.safeParse(input.metadata);
  if (!metadata.success || !hasCanonicalPublishedShape(input.metadata, metadata.data)) return false;
  if (input.daemonState === null) return true;
  const daemonState = MachinePublishedDaemonStateV1Schema.safeParse(input.daemonState);
  // Existing additive presentation children (CLI update facts) may drop unknown
  // fields on parse. Safety requires the actual blob to already be canonical.
  return daemonState.success && hasCanonicalPublishedShape(input.daemonState, daemonState.data);
}

/** Authored fields are strict. An encrypted snapshot CAS can carry forward untouched admitted fields. */
export function parseMachinePublishedMetadataV1(value: unknown, incumbent?: MachinePublishedMetadataV1): MachinePublishedMetadataV1 {
  const schema = MachinePublishedMetadataV1Schema;
  const carried = incumbent && value && typeof value === 'object' && !Array.isArray(value)
    ? Object.entries(incumbent).filter(([field, previous]) => Object.hasOwn(schema.shape, field)
      && Object.hasOwn(value, field) && sameStrictJsonValue(Reflect.get(value, field), previous))
    : [];
  const snapshot = carried.length ? { ...value as object, ...Object.fromEntries(carried) } : value;
  const parsed = (carried.length ? z.extend(schema, Object.fromEntries(carried.map(([field]) => [field, z.unknown()]))) : schema)
    .safeParse(snapshot);
  if (!parsed.success || !hasCanonicalPublishedShape(snapshot, parsed.data)) {
    throw Object.assign(new Error('Unsupported Machine metadata publication'), { retryable: false });
  }
  // The dynamic shape keeps the static field types except for values copied from the typed incumbent.
  return parsed.data as MachinePublishedMetadataV1;
}

export function parseMachinePublishedDaemonStateV1(value: unknown): MachinePublishedDaemonStateV1 {
  const parsed = MachinePublishedDaemonStateV1Schema.safeParse(value);
  if (!parsed.success || !hasCanonicalPublishedShape(value, parsed.data)) {
    throw Object.assign(new Error('Unsupported Machine daemon-state publication'), { retryable: false });
  }
  return parsed.data;
}
