import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { IrohEndpointDescriptorV1Schema } from '../connectivity/iroh/endpointDescriptorV1.js';
import { ACCOUNT_MODE_DOWNGRADE_UNVERIFIED } from '../account/encryptionMode.js';
import { createStoredReadSchema, defineStoredReadProjection } from '../json/storedReadSchema.js';

import {
  MachineOperationProtocolCapabilityV1Schema,
  MachineOperationProtocolVersionsV1Schema,
  MachineSessionSpawnProtocolCapabilityV1Schema,
  projectMachineProtocolVersions,
  type MachineOperationProtocolCapabilityV1,
} from './operationProtocolCapabilityPrimitivesV1.js';
export {
  MachineOperationProtocolCapabilityV1Schema,
  MachineOperationProtocolVersionsV1Schema,
  MachineSessionSpawnProtocolCapabilityV1Schema,
  type MachineOperationProtocolCapabilityV1,
} from './operationProtocolCapabilityPrimitivesV1.js';

const MachineProviderBrokerOperationProtocolCapabilitySchema = lazyZodSchema(() => {
  const latest = 4;
  return z.readonly(z.strictObject({
    protocolVersions: projectMachineProtocolVersions(z.union([
      MachineOperationProtocolVersionsV1Schema,
      z.readonly(z.tuple([z.literal(1), z.literal(3)])),
      z.readonly(z.tuple([z.literal(1), z.literal(latest)])),
      z.readonly(z.tuple([z.literal(1), z.literal(2), z.literal(latest)])),
      z.readonly(z.tuple([z.literal(1), z.literal(3), z.literal(latest)])),
      z.readonly(z.tuple([z.literal(1), z.literal(2), z.literal(3), z.literal(latest)])),
      z.readonly(z.tuple([z.literal(1), z.literal(2)])),
      z.readonly(z.tuple([z.literal(1), z.literal(2), z.literal(3)])),
    ]), latest),
  }));
});

const MachineSessionInputAdmissionCapabilitySchema = lazyZodSchema(() => {
  const latest = 4;
  return z.readonly(z.strictObject({
    protocolVersions: projectMachineProtocolVersions(z.union([
      MachineOperationProtocolVersionsV1Schema,
      z.readonly(z.tuple([z.literal(1), z.literal(2)])),
      z.readonly(z.tuple([z.literal(1), z.literal(2), z.literal(3)])),
      z.readonly(z.tuple([z.literal(1), z.literal(2), z.literal(3), z.literal(latest)])),
    ]), latest),
  }));
});

const MachineSessionStartProvenanceCapabilitySchema = lazyZodSchema(() => {
  const latest = 2;
  return z.readonly(z.strictObject({
    protocolVersions: projectMachineProtocolVersions(z.union([
      MachineOperationProtocolVersionsV1Schema,
      z.readonly(z.tuple([z.literal(1), z.literal(latest)])),
    ]), latest),
  }));
});

/**
 * Current transport identity published by the authenticated daemon through the
 * existing complete Machine projection. The projection's server-assigned
 * revision supplies currentness; optional connection hints use the same bounded
 * descriptor validation as every other Iroh endpoint projection.
 */
export const MachineIrohEndpointCapabilityV1Schema = lazyZodSchema(() => z.readonly((<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(IrohEndpointDescriptorV1Schema, {
    protocolVersions: MachineOperationProtocolVersionsV1Schema,
  }))));

const MachineEnrollmentRecoverySchema = lazyZodSchema(() => z.nullable(z.literal(ACCOUNT_MODE_DOWNGRADE_UNVERIFIED)));

const MachineOperationProtocolCapabilitiesV1ObjectSchema = lazyZodSchema(() => z.strictObject({
    // Installed ingress enforces the admitted requester's execution/file boundary
    // or refuses before effects. This is not native setup/effectiveness evidence.
    requesterExecutionIsolation: z.optional(MachineOperationProtocolCapabilityV1Schema),
    // Reads the Team and metadata-version facts on a guest's admission stamp. Stamps are strict,
    // so Home leaves those facts out for a computer that doesn't publish this.
    ownerShareAdmission: z.optional(MachineOperationProtocolCapabilityV1Schema),
    sessionInputAdmission: z.optional(MachineSessionInputAdmissionCapabilitySchema),
    sessionMessageReply: z.optional(MachineOperationProtocolCapabilityV1Schema),
    // Published only once the admitted host can open B witnesses and release held Pending input.
    sessionPendingResetStart: z.optional(MachineOperationProtocolCapabilityV1Schema),
    sessionSpawn: z.optional(MachineSessionSpawnProtocolCapabilityV1Schema),
    sessionHelperAccountLoans: z.optional(MachineOperationProtocolCapabilityV1Schema),
    sessionSpawnPlacementOrigin: z.optional(MachineOperationProtocolCapabilityV1Schema),
    sessionStartProvenance: z.optional(MachineSessionStartProvenanceCapabilitySchema),
    sessionSpawnAuthoringOrigin: z.optional(MachineOperationProtocolCapabilityV1Schema),
    pluginWebhookClaim: z.optional(MachineOperationProtocolCapabilityV1Schema),
    /** Exact parent-PAT plus installation-signed downstream request support. */
    externalActionExecutionAuthorization: z.optional(MachineOperationProtocolCapabilityV1Schema),
    irohMachineEndpoint: z.optional(MachineIrohEndpointCapabilityV1Schema),
    localServicePreviewNativeAccess: z.optional(MachineOperationProtocolCapabilityV1Schema),
    // This declares the broker application ingress, not source/resource readiness.
    // Daemons publish it only after handler registration and Home support negotiation.
    providerBrokerIngress: z.optional(MachineProviderBrokerOperationProtocolCapabilitySchema),
    // Bounded finite-transfer RPC ingress. A host publishes it only after those
    // handlers are installed, which is what lets a client that has no daemon
    // state at all — an ephemeral Session Runner — still be reachable for
    // attachment transfer without inferring support from liveness or version.
    finiteTransferRpc: z.optional(MachineOperationProtocolCapabilityV1Schema),
    // Finite Project execution support is installed-handler-backed, independently
    // of user accepting policy and current queue capacity.
    projectFiniteExecution: z.optional(MachineOperationProtocolCapabilityV1Schema),
    // Authentication and control RPC family backed by an attached daemon runtime.
    connectedAccountAuthentication: z.optional(MachineOperationProtocolCapabilityV1Schema),
    poolSelectionBatch: z.optional(MachineOperationProtocolCapabilityV1Schema),
    // Capture index projections accept the caller's viewport-derived page limit.
    scmComparisonIndexPaging: z.optional(MachineOperationProtocolCapabilityV1Schema),
    // Live status projections accept the caller's viewport-derived page limit.
    scmStatusSnapshotPaging: z.optional(MachineOperationProtocolCapabilityV1Schema),
    filesystemDirectoryPaging: z.optional(MachineOperationProtocolCapabilityV1Schema),
    guardActivityViewerDay: z.optional(MachineOperationProtocolCapabilityV1Schema),
    // Host-owned optional context composition. Wake is deliberately absent
    // until the centralized context-only producer exists.
    sessionFollow: z.optional(z.readonly(z.strictObject({
      contextV1: z.literal(true),
      wakeOnHumanChangeV1: z.optional(z.literal(true)),
    }))),
    // The installed daemon's Account-mode refusal. Null records recovery; absent means unobserved.
    enrollmentRecovery: z.optional(MachineEnrollmentRecoverySchema),
  }));

export const MachineOperationProtocolCapabilitiesV1Schema = defineStoredReadProjection(
  lazyZodSchema(() => z.readonly(MachineOperationProtocolCapabilitiesV1ObjectSchema)),
  () => {
    const shape = MachineOperationProtocolCapabilitiesV1ObjectSchema.shape;
    // A leaf that cannot be negotiated supplies no support, without withdrawing
    // independently valid siblings.
    const readShape = Object.fromEntries(Object.entries(shape).map(([name, schema]) => [
      name, z.catch(createStoredReadSchema(schema), undefined),
    ])) as { [K in keyof typeof shape]: z.ZodMiniCatch<(typeof shape)[K]> };
    return z.readonly(z.object(readShape));
  },
);

/** Retained reads strip extras and isolate invalid leaves; writes stay strict. */
export const MachineOperationProtocolCapabilitiesV1StoredReadSchema = createStoredReadSchema(
  MachineOperationProtocolCapabilitiesV1Schema,
);

export type MachineOperationProtocolCapabilitiesV1 = z.infer<
  typeof MachineOperationProtocolCapabilitiesV1Schema
>;
export type MachineOperationProtocolCapabilityNameV1 = Exclude<keyof MachineOperationProtocolCapabilitiesV1, 'enrollmentRecovery'>;
export type MachineIrohEndpointAuthorityV1 = Readonly<{
  endpointId: string;
  relayUrls?: readonly string[];
  directAddresses?: readonly string[];
  revision: number;
}>;

/** Fail-closed reader for endpoint facts plus their accepted projection revision. */
export function readMachineIrohEndpointAuthorityV1(input: Readonly<{
  capabilities: unknown;
  revision: unknown;
  requiredCapability?: MachineOperationProtocolCapabilityNameV1;
}>): MachineIrohEndpointAuthorityV1 | null {
  const capabilities = MachineOperationProtocolCapabilitiesV1StoredReadSchema.safeParse(input.capabilities);
  if (
    !capabilities.success
    || (input.requiredCapability !== undefined && !capabilities.data[input.requiredCapability])
    || !Number.isInteger(input.revision)
    || (input.revision as number) < 1
    || !capabilities.data.irohMachineEndpoint
  ) return null;
  return {
    endpointId: capabilities.data.irohMachineEndpoint.endpointId,
    ...(capabilities.data.irohMachineEndpoint.relayUrls
      ? { relayUrls: capabilities.data.irohMachineEndpoint.relayUrls }
      : {}),
    ...(capabilities.data.irohMachineEndpoint.directAddresses
      ? { directAddresses: capabilities.data.irohMachineEndpoint.directAddresses }
      : {}),
    revision: input.revision as number,
  };
}

/**
 * This is intentionally a narrow Machine mutation rather than a generic
 * capability registry. The authenticated socket identity remains authoritative
 * when the optional payload id is absent or disagrees.
 */
export const MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1 =
  'machine-update-operation-protocol-capabilities';

const MachineOperationProtocolCapabilityMachineIdSchema = lazyZodSchema(() => z
  .string().check(z.trim(), z.minLength(1), z.maxLength(256)));

const MachineCapabilityPublicationObjectSchema = lazyZodSchema(() =>
  z.omit(MachineOperationProtocolCapabilitiesV1ObjectSchema, { enrollmentRecovery: true }));

const MachineCapabilityPublicationRequestObjectSchema = lazyZodSchema(() => z.strictObject({
  machineId: z.optional(MachineOperationProtocolCapabilityMachineIdSchema),
  capabilities: z.readonly(MachineCapabilityPublicationObjectSchema),
}));

/**
 * A daemon always sends its complete current projection. Persisted projections
 * replace rather than merge, so omitting a leaf explicitly withdraws it.
 */
export const MachineUpdateOperationProtocolCapabilitiesRequestV1Schema = lazyZodSchema(() =>
  z.readonly(MachineCapabilityPublicationRequestObjectSchema));

export type MachineUpdateOperationProtocolCapabilitiesRequestV1 = z.infer<
  typeof MachineUpdateOperationProtocolCapabilitiesRequestV1Schema
>;

/** The recovery observation has its own write arm, independent of handler registration. */
const MachineEnrollmentRecoveryPublicationRequestSchema = lazyZodSchema(() => z.readonly(z.strictObject({
  machineId: z.optional(MachineOperationProtocolCapabilityMachineIdSchema),
  enrollmentRecovery: MachineEnrollmentRecoverySchema,
})));

export const MachineRuntimeFactsPublicationRequestV1Schema = lazyZodSchema(() => z.union([
  MachineUpdateOperationProtocolCapabilitiesRequestV1Schema,
  MachineEnrollmentRecoveryPublicationRequestSchema,
]));

/** Home negotiates the advertised capabilities. The mutation envelope and recovery arm stay exact. */
export const MachineRuntimeFactsPublicationRequestV1ReadSchema = lazyZodSchema(() => z.union([
  z.readonly(z.extend(MachineCapabilityPublicationRequestObjectSchema, {
    capabilities: z.readonly(z.extend(createStoredReadSchema(MachineCapabilityPublicationObjectSchema), {
      enrollmentRecovery: z.optional(z.never()),
    })),
  })),
  MachineEnrollmentRecoveryPublicationRequestSchema,
]));

export type MachineRuntimeFactsPublicationRequestV1 = z.infer<typeof MachineRuntimeFactsPublicationRequestV1Schema>;

export const MachineUpdateOperationProtocolCapabilitiesResponseV1Schema = lazyZodSchema(() => z.readonly(z
  .discriminatedUnion('result', [
    z.strictObject({
      v: z.literal(1),
      result: z.literal('success'),
      revision: z.number().check(z.int(), z.positive()),
    }),
    z.strictObject({
      v: z.literal(1),
      result: z.literal('error'),
      code: z.enum(['invalid_request', 'machine_unavailable', 'internal_error']),
    }),
  ])));

export type MachineUpdateOperationProtocolCapabilitiesResponseV1 = z.infer<
  typeof MachineUpdateOperationProtocolCapabilitiesResponseV1Schema
>;

/**
 * Capability absence or a malformed persisted leaf is incompatible. This is the
 * sole predicate for exact Machine-operation protocol leaves; callers must not
 * infer support from daemon version, liveness, or encrypted daemon state.
 */
export function supportsMachineOperationProtocolCapabilityV1(
  capabilities: unknown,
  capability: MachineOperationProtocolCapabilityNameV1,
): boolean {
  const parsed = MachineOperationProtocolCapabilitiesV1StoredReadSchema.safeParse(capabilities);
  if (!parsed.success) return false;
  const leaf = parsed.data[capability];
  return leaf !== undefined
    && 'protocolVersions' in leaf
    && leaf.protocolVersions[0] === 1;
}

/** The highest advertised start-provenance epoch this sender understands. */
export function readMachineSessionStartProvenanceProtocolVersionV1(capabilities: unknown): 1 | 2 | undefined {
  const parsed = MachineOperationProtocolCapabilitiesV1StoredReadSchema.safeParse(capabilities);
  return parsed.success ? parsed.data.sessionStartProvenance?.protocolVersions.at(-1) : undefined;
}

export function supportsMachineSessionSpawnProtocolVersionV1(
  capabilities: unknown,
  protocolVersion: 1 | 2 | 3 | 4,
): boolean {
  const parsed = MachineOperationProtocolCapabilitiesV1StoredReadSchema.safeParse(capabilities);
  return parsed.success
    && parsed.data.sessionSpawn?.protocolVersions.some((version) => version === protocolVersion) === true;
}

/** Primary input uses V1, exact Run input V2, explicit Run recovery V3, and retained native answers V4. */
export function supportsMachineSessionInputAdmissionProtocolVersion(
  capabilities: unknown,
  version: z.infer<typeof MachineSessionInputAdmissionCapabilitySchema>['protocolVersions'][number],
): boolean {
  const parsed = MachineOperationProtocolCapabilitiesV1StoredReadSchema.safeParse(capabilities);
  if (!parsed.success) return false;
  return parsed.data.sessionInputAdmission?.protocolVersions.some((supported) => supported === version) === true;
}

/** Follow is supported only by its own valid stored Machine capability leaf. */
export function supportsMachineSessionFollowContextV1(capabilities: unknown): boolean {
  const parsed = MachineOperationProtocolCapabilitiesV1StoredReadSchema.safeParse(capabilities);
  return parsed.success && parsed.data.sessionFollow?.contextV1 === true;
}

export function supportsMachineSessionFollowWakeOnHumanChangeV1(capabilities: unknown): boolean {
  const parsed = MachineOperationProtocolCapabilitiesV1StoredReadSchema.safeParse(capabilities);
  return parsed.success
    && parsed.data.sessionFollow?.contextV1 === true
    && parsed.data.sessionFollow.wakeOnHumanChangeV1 === true;
}

/** Exact broker application epoch, decided from the one stored capability leaf. */
export function supportsMachineProviderBrokerProtocolVersion(capabilities: unknown, version: 1 | 2 | 3 | 4): boolean {
  const parsed = MachineOperationProtocolCapabilitiesV1StoredReadSchema.safeParse(capabilities);
  return parsed.success && parsed.data.providerBrokerIngress?.protocolVersions.some(supported => supported === version) === true;
}
