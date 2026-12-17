import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { defineStoredReadProjection } from '../../json/storedReadSchema.js';
import { createProtocolStoredReadSchema } from '../../plugins/actions/protocolComposableSchema.js';
import { NonBlankOpaqueIdentifierSchema } from '../../strings/opaqueIdentifier.js';
import { ExternalSessionsSourceSchema } from '../external/sourceCatalog.js';
import {
  buildQualifiedPluginContributionKey,
  PluginContributionIdentityV1Schema,
  resolveAgentIdFromPersistedContributionIdentityV1,
  resolvePersistedContributionIdentityV1FromAgentId,
  type PluginContributionIdentityV1,
} from '../../plugins/contributionIdentity.js';

type RuntimeDescriptorAgentShape = Readonly<Record<string, unknown>>;

export type RuntimeDescriptorAgentExtraV1 = Readonly<{
  owner: string;
  schemaId: string;
  v: number;
} & Record<string, unknown>>;

export const NativeExternalTranscriptSourceSchema = lazyZodSchema(() => z.strictObject({
  machineId: NonBlankOpaqueIdentifierSchema,
  remoteSessionId: NonBlankOpaqueIdentifierSchema,
  source: ExternalSessionsSourceSchema,
}));

export type RuntimeDescriptorEnvelopeV1<
  TAgentId extends string = string,
  TAgent extends RuntimeDescriptorAgentShape = RuntimeDescriptorAgentShape,
> = Readonly<{
  v: 1;
  agentId: TAgentId;
  agent: TAgent;
} & Record<string, unknown>>;

export type RuntimeDescriptorV1 = RuntimeDescriptorEnvelopeV1;

/** The qualified Cloud source selector used before a runtime has opened. */
export function buildCloudAgentInventoryDescriptorV1(identity: PluginContributionIdentityV1): RuntimeDescriptorEnvelopeV1<string, { source: 'cloud' }> {
  return { v: 1, agentId: buildQualifiedPluginContributionKey(identity), agent: { source: 'cloud' } };
}
export type PersistedRuntimeDescriptorV1 =
  | RuntimeDescriptorV1
  | Readonly<{
      v: 1;
      agentIdentity: PluginContributionIdentityV1;
      agent: RuntimeDescriptorAgentShape;
    } & Record<string, unknown>>;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function normalizeLegacyRuntimeDescriptorPayloadKeys(record: Record<string, unknown>): Record<string, unknown> {
  if (!Object.hasOwn(record, 'provider')) return record;
  const { provider: legacyPayload, ...rest } = record;
  if (Object.hasOwn(record, 'agent')) return rest;
  const payloadRecord = asRecord(legacyPayload);
  if (!payloadRecord) return { ...rest, agent: legacyPayload };
  if (!Object.hasOwn(payloadRecord, 'providerExtra')) return { ...rest, agent: payloadRecord };
  const { providerExtra: legacyExtra, ...payloadRest } = payloadRecord;
  const agentPayload = Object.hasOwn(payloadRecord, 'agentExtra')
    ? payloadRest
    : { ...payloadRest, agentExtra: legacyExtra };
  return { ...rest, agent: agentPayload };
}

function normalizeDeployedRuntimeDescriptorV1(value: unknown): unknown {
  const record = asRecord(value);
  if (!record) return value;

  const hasAgentIdentity = Object.hasOwn(record, 'agentIdentity');
  const hasAgentId = Object.hasOwn(record, 'agentId');
  const hasProviderId = Object.hasOwn(record, 'providerId');
  const agentId = typeof record.agentId === 'string' && record.agentId.trim()
    ? record.agentId.trim()
    : null;
  const agentIdentity = hasAgentIdentity
    ? createProtocolStoredReadSchema(PluginContributionIdentityV1Schema).safeParse(record.agentIdentity)
    : null;
  if (hasAgentIdentity && !agentIdentity?.success) return undefined;
  const identityAgentId = agentIdentity?.success
    ? resolveAgentIdFromPersistedContributionIdentityV1(agentIdentity.data)
    : null;
  if (hasAgentIdentity && !identityAgentId) return undefined;
  if (identityAgentId && agentId && identityAgentId !== agentId) return undefined;

  const {
    agentIdentity: _persistedAgentIdentity,
    ...withoutAgentIdentity
  } = record;
  const identityNormalized = identityAgentId
    ? { ...withoutAgentIdentity, agentId: identityAgentId }
    : withoutAgentIdentity;
  if (!hasProviderId) {
    return normalizeLegacyRuntimeDescriptorPayloadKeys(identityNormalized);
  }

  const providerId = typeof record.providerId === 'string' && record.providerId.trim()
    ? record.providerId.trim()
    : null;
  const normalizedAgentId = identityAgentId ?? agentId;
  if (!providerId || ((hasAgentId || hasAgentIdentity) && (!normalizedAgentId || normalizedAgentId !== providerId))) {
    return undefined;
  }

  const { providerId: _legacyProviderId, ...canonical } = identityNormalized;
  return normalizeLegacyRuntimeDescriptorPayloadKeys({
    ...canonical,
    agentId: normalizedAgentId ?? providerId,
  });
}

function createRuntimeDescriptorAgentSchema(zod: typeof z) {
  const schema = zod.looseObject({
    agentExtra: zod.optional(createRuntimeDescriptorAgentExtraV1Schema(zod)),
  });
  // This is Agent-owned recovery data, not a generic Session-domain projection.
  return defineStoredReadProjection(schema, () => schema);
}

function createRuntimeDescriptorAgentExtraV1Schema(zod: typeof z) {
  const schema = zod.looseObject({
    owner: zod.string().check(zod.minLength(1)),
    schemaId: zod.string().check(zod.minLength(1)),
    v: zod.number().check(zod.int(), zod.minimum(1)),
  });
  return defineStoredReadProjection(schema, () => schema);
}

export function createRuntimeDescriptorV1Schema(zod: typeof z) {
  const schema = (<I extends z.core.$ZodType, O extends z.core.$ZodType>(input: I, output: O) => new zod.ZodMiniPipe({ type: 'pipe', in: input, out: output }) as z.ZodMiniPipe<I, O>)(zod.transform(normalizeDeployedRuntimeDescriptorV1), zod.looseObject({
      v: zod.literal(1),
      agentId: zod.string().check(zod.minLength(1)),
      agent: createRuntimeDescriptorAgentSchema(zod),
    }));
  // Agent recovery state is explicitly native JSON, not unknown typed fields.
  // The same owner validates identity/aliases while preserving these bags.
  return defineStoredReadProjection(schema, () => schema);
}

export const RuntimeDescriptorV1Schema = createRuntimeDescriptorV1Schema(z);

/**
 * Portable authored subset of a runtime descriptor.
 *
 * Runtime descriptors used for live Session identity are intentionally open for
 * Agent-owned recovery data. Authored recipes instead retain only launch
 * selection: backend mode and the existing Connected Service binding identity.
 * Provider Session ids, host paths/endpoints, runtime handles and unknown fields
 * are therefore rejected at this boundary.
 */
export const PortableRuntimeDescriptorV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  agentId: z.string().check(z.trim(), z.minLength(1)),
  agent: z.strictObject({
    backendMode: z.string().check(z.trim(), z.minLength(1)),
    home: z.optional(z.enum(['user', 'connectedService'])),
    connectedServiceId: z.optional(z.string().check(z.trim(), z.minLength(1))),
    connectedServiceProfileId: z.optional(z.string().check(z.trim(), z.minLength(1))),
    connectedServiceGroupId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  }),
}));
export type PortableRuntimeDescriptorV1 = z.infer<typeof PortableRuntimeDescriptorV1Schema>;

export function readRuntimeDescriptorV1(value: unknown): RuntimeDescriptorV1 | null {
  const parsed = RuntimeDescriptorV1Schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function writeRuntimeDescriptorV1ForPersistence(
  value: RuntimeDescriptorV1,
): PersistedRuntimeDescriptorV1 {
  const descriptor = RuntimeDescriptorV1Schema.parse(value);
  const identity = resolvePersistedContributionIdentityV1FromAgentId(descriptor.agentId);
  if (!identity) return descriptor;
  const {
    agentId: _runtimeAgentId,
    ...rest
  } = descriptor;
  return {
    ...rest,
    agentIdentity: identity,
  };
}

export function readRuntimeDescriptorV1ForAgent<TAgentId extends string>(
  value: unknown,
  agentId: TAgentId,
): RuntimeDescriptorEnvelopeV1<TAgentId> | null;
export function readRuntimeDescriptorV1ForAgent<TAgentId extends string>(
  value: unknown,
  agentId: TAgentId,
): RuntimeDescriptorEnvelopeV1<TAgentId> | null {
  const parsed = readRuntimeDescriptorV1(value);
  return parsed?.agentId === agentId ? parsed as RuntimeDescriptorEnvelopeV1<TAgentId> : null;
}
