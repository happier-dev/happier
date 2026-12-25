import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { AgentModelOptionValueIdSchema } from '../../models/descriptor.js';

import { ConnectedAccountServiceKeyIngressSchema } from '../../connect/connectedServiceBindings.js';
import { checkUniqueSessionEnvName, SessionEnvOverlayEntryV1Schema } from '../../spawn/envOverlay.js';
import { PluginLocalizedStringV2Schema } from '../../plugins/contributions/publicTypes.js';
import { ProviderCredentialFormatKindV1Schema } from '../credentials/v1.js';
import {
  PROVIDER_WIRE_PROTOCOL_LIMITS_V1,
  ProviderCompatibilityEvidenceV1Schema,
  ProviderWireProtocolSchema,
} from '../capabilities/v1.js';
import {
  normalizeProviderCredentialHeaderName,
  normalizeProviderQueryParameterName,
} from '../safety/headers.js';

export const ModelSelectionApplyPolicySchema = lazyZodSchema(() => z.enum(['live', 'next_prompt', 'restart_session', 'unsupported']));
export type ModelSelectionApplyPolicy = z.infer<typeof ModelSelectionApplyPolicySchema>;

function canonicalTransportNameSchema(normalize: (value: string) => string) {
  return z.pipe(z.string(), z.transform((value, ctx) => {
    try {
      return normalize(value);
    } catch {
      ctx.issues.push({ code: 'custom', message: 'Invalid credential transport support name', input: ctx.value });
      return z.NEVER;
    }
  }));
}

const AgentCredentialHeaderSupportNameSchema = canonicalTransportNameSchema(
  normalizeProviderCredentialHeaderName,
);
const AgentCredentialQuerySupportNameSchema = canonicalTransportNameSchema(
  normalizeProviderQueryParameterName,
);

export const AgentCredentialTransportSupportV1Schema = lazyZodSchema(() => z.strictObject({
  protocol: ProviderWireProtocolSchema,
  destination: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('httpHeader'),
      names: z.union([z.literal('anyValidated'), z.array(AgentCredentialHeaderSupportNameSchema).check(z.minLength(1), z.maxLength(32))]),
      formats: z.array(ProviderCredentialFormatKindV1Schema).check(z.minLength(1), z.maxLength(3)),
    }),
    z.strictObject({
      kind: z.literal('queryParam'),
      names: z.union([z.literal('anyValidated'), z.array(AgentCredentialQuerySupportNameSchema).check(z.minLength(1), z.maxLength(32))]),
      formats: z.array(ProviderCredentialFormatKindV1Schema).check(z.minLength(1), z.maxLength(3)),
    }),
  ]),
}).check(z.superRefine((value, ctx) => {
  if (Array.isArray(value.destination.names)) {
    const names = value.destination.kind === 'httpHeader'
      ? value.destination.names.map((name) => name.toLowerCase())
      : value.destination.names;
    if (new Set(names).size !== names.length) ctx.addIssue({ code: 'custom', path: ['destination', 'names'], message: 'Transport names must be unique under destination name semantics' });
  }
  if (new Set(value.destination.formats).size !== value.destination.formats.length) {
    ctx.addIssue({ code: 'custom', path: ['destination', 'formats'], message: 'Transport formats must be unique' });
  }
})));
export type AgentCredentialTransportSupportV1 = z.infer<typeof AgentCredentialTransportSupportV1Schema>;

export const AgentProviderRequirementsV1Schema = lazyZodSchema(() => z.strictObject({
  acceptsProtocols: z.array(ProviderWireProtocolSchema).check(z.minLength(1), z.maxLength(PROVIDER_WIRE_PROTOCOL_LIMITS_V1.maxProtocolsPerDeclaration)),
  required: z.strictObject({
    streaming: z.optional(z.literal(true)),
    toolRoundTrips: z.optional(z.literal(true)),
    statefulResponses: z.optional(z.literal(true)),
    reasoningControls: z.optional(z.literal(true)),
  }),
  requiresModelContextWindow: z.optional(z.literal(true)),
  credentialSupport: z.strictObject({
    supportsNoAuth: z.boolean(),
    /** True consumes every companion secret. A positive integer declares the adapter's fixed slot capacity. */
    supportsAdditionalCredentials: z.optional(z.union([z.literal(true), z.int().check(z.minimum(1))])),
    /**
     * Narrows `supportsNoAuth` to the protocols the Agent's driver can actually
     * dispatch without an Authorization header. Absent means every accepted
     * protocol. An Agent whose only credential-free driver speaks one wire
     * protocol declares that protocol here rather than advertising blanket
     * no-auth support and fabricating a placeholder credential at launch.
     */
    noAuthProtocols: z.optional(z.array(ProviderWireProtocolSchema).check(z.minLength(1), z.maxLength(PROVIDER_WIRE_PROTOCOL_LIMITS_V1.maxProtocolsPerDeclaration))),
    apiKeyTransports: z.array(AgentCredentialTransportSupportV1Schema).check(z.maxLength(32)),
    /** Alternatives scoped by protocol: primary or companion must match at least one; no entry means no extra constraint. */
    requiredApiKeyTransports: z.optional(z.array(AgentCredentialTransportSupportV1Schema).check(z.minLength(1), z.maxLength(32))),
  }),
  authIsolation: z.strictObject({
    suppressConnectedServiceIds: z.array(ConnectedAccountServiceKeyIngressSchema).check(z.maxLength(32)),
    ownedEnvKeys: z.array(SessionEnvOverlayEntryV1Schema.shape.name),
    /** Declared session configuration keys emitted only when this binding consumes them. */
    optionalOwnedEnvKeys: z.optional(z.array(SessionEnvOverlayEntryV1Schema.shape.name)),
  }).check(z.superRefine(({ ownedEnvKeys, optionalOwnedEnvKeys }, ctx) => {
    const seen = new Set<string>();
    for (const name of ownedEnvKeys) {
      checkUniqueSessionEnvName(seen, name, ctx, ['ownedEnvKeys'], 'Owned environment keys must be unique');
    }
    for (const name of optionalOwnedEnvKeys ?? []) {
      checkUniqueSessionEnvName(
        seen, name, ctx, ['optionalOwnedEnvKeys'], 'Optional environment keys must be unique and disjoint from required keys',
      );
    }
  })),
  materialization: z.enum(['spawnEnv', 'engineConfig', 'configFile']),
  applyPolicy: ModelSelectionApplyPolicySchema,
  /** Additional model selections consumed by this Agent's Provider binding adapter. */
  modelRoles: z.optional(z.array(z.strictObject({ id: z.string(), title: PluginLocalizedStringV2Schema }))),
  supportsFreeformModelIds: z.boolean(),
  /** Applies the selected Provider model's canonical reasoning_effort option. */
  supportsReasoningEffort: z.optional(z.literal(true)),
  /**
   * Which Provider models without an effort list still get the chosen effort: any, or only those known to reason.
   * Absent means a new start with one is refused.
   */
  sendsUnlistedReasoningEffort: z.optional(z.enum(['any_model', 'reasoning_models'])),
  /** Applies a model's binary thinking choice on supported wire protocols. */
  supportsThinkingControl: z.optional(z.literal(true)),
  /** Native effort values the Agent can apply; omitted accepts the Provider's declared values. */
  reasoningEffortValues: z.optional(z.array(AgentModelOptionValueIdSchema).check(z.minLength(1))),
}).check(z.superRefine((value, ctx) => {
  if (new Set(value.acceptsProtocols).size !== value.acceptsProtocols.length) {
    ctx.addIssue({ code: 'custom', path: ['acceptsProtocols'], message: 'Accepted protocols must be unique' });
  }
  if (new Set(value.authIsolation.suppressConnectedServiceIds).size !== value.authIsolation.suppressConnectedServiceIds.length) {
    ctx.addIssue({ code: 'custom', path: ['authIsolation', 'suppressConnectedServiceIds'], message: 'Suppressed service ids must be unique' });
  }
  const noAuthProtocols = value.credentialSupport.noAuthProtocols;
  if (noAuthProtocols) {
    if (!value.credentialSupport.supportsNoAuth) {
      ctx.addIssue({ code: 'custom', path: ['credentialSupport', 'noAuthProtocols'], message: 'No-auth protocols require no-auth support' });
    }
    if (new Set(noAuthProtocols).size !== noAuthProtocols.length) {
      ctx.addIssue({ code: 'custom', path: ['credentialSupport', 'noAuthProtocols'], message: 'No-auth protocols must be unique' });
    }
    noAuthProtocols.forEach((protocol, index) => {
      if (!value.acceptsProtocols.includes(protocol)) {
        ctx.addIssue({ code: 'custom', path: ['credentialSupport', 'noAuthProtocols', index], message: 'No-auth protocol is not accepted by this Agent' });
      }
    });
  }
})));

/**
 * The single decision for "can this Agent drive this wire protocol with no
 * credential at all". Compatibility acceptance, reason codes and the candidate
 * projection all consume it so one declaration decides selection.
 */
export function agentSupportsNoAuthForProtocolV1(
  agent: Readonly<{ credentialSupport: Readonly<{
    supportsNoAuth: boolean;
    noAuthProtocols?: readonly z.infer<typeof ProviderWireProtocolSchema>[];
  }> }>,
  protocol: z.infer<typeof ProviderWireProtocolSchema>,
): boolean {
  if (!agent.credentialSupport.supportsNoAuth) return false;
  const scoped = agent.credentialSupport.noAuthProtocols;
  return scoped === undefined || scoped.includes(protocol);
}
export type AgentProviderRequirementsV1 = z.infer<typeof AgentProviderRequirementsV1Schema>;

export const PROVIDER_COMPATIBILITY_REASON_CODES_V1 = [
  'no_compatible_protocol',
  'no_auth_unsupported',
  'credential_transport_unavailable',
  'optional_credential_no_auth_unsupported',
  'capability_streaming_unsupported',
  'capability_streaming_unknown',
  'capability_toolRoundTrips_unsupported',
  'capability_toolRoundTrips_unknown',
  'capability_statefulResponses_unsupported',
  'capability_statefulResponses_unknown',
  'capability_reasoningControls_unsupported',
  'capability_reasoningControls_unknown',
  'model_required_for_capability_resolution',
  'model_context_window_required',
  'model_capability_toolRoundTrips_unsupported',
  'model_capability_toolRoundTrips_unknown',
  'model_capability_reasoningControls_unsupported',
  'model_capability_reasoningControls_unknown',
  'compatibility_override_incompatible',
  'compatibility_override_experimental',
  'compatibility_evidence_missing',
  'model_capability_evidence_required',
  'agent_external_providers_unsupported',
  'adapter_contract_invalid',
] as const;

export const ProviderCompatibilityReasonCodeV1Schema = lazyZodSchema(() => z.enum(PROVIDER_COMPATIBILITY_REASON_CODES_V1));
export type ProviderCompatibilityReasonCodeV1 = z.infer<typeof ProviderCompatibilityReasonCodeV1Schema>;

export const ProviderBindingCompatibilityV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('verified'),
    selectedProtocol: ProviderWireProtocolSchema,
    evidence: ProviderCompatibilityEvidenceV1Schema,
  }),
  z.strictObject({
    status: z.literal('experimental'),
    selectedProtocol: ProviderWireProtocolSchema,
    reasons: z.array(ProviderCompatibilityReasonCodeV1Schema).check(z.minLength(1)),
    confirmationScope: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('connection') }),
      z.strictObject({ kind: z.literal('model'), modelId: z.string().check(z.trim(), z.minLength(1)) }),
    ]),
    evidence: z.optional(ProviderCompatibilityEvidenceV1Schema),
  }),
  z.strictObject({
    status: z.literal('incompatible'),
    reasons: z.array(ProviderCompatibilityReasonCodeV1Schema).check(z.minLength(1)),
  }),
]));
export type ProviderBindingCompatibilityV1 = z.infer<typeof ProviderBindingCompatibilityV1Schema>;
