import { readNonAuthoritativeLinkedExternalSessionV1FromMetadata, resolveLinkedExternalSessionMetadataV1, type LinkedExternalSessionV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';
import { readAcpConfiguredBackendV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/acpConfiguredBackendV1';
import { isConcreteLegacyConfiguredBackendId, isInvalidNestedLegacyCustomAcpPlaceholder, readLegacyConfiguredAcpBackendId } from '@happier-dev/protocol/backends/targets/compat/customAcp';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { BackendTargetRefV2, ExternalSessionAgentId } from '@happier-dev/protocol';
import {
  AGENT_IDS,
  BUNDLED_AGENT_CONTRIBUTION_IDENTITIES,
  isBundledAgentId,
  type BundledAgentId,
} from './generated/agentIds.js';
import {
  normalizeBundledAgentRoutingId,
  resolveBundledAgentIdFromContributionIdentity,
} from './agentRoutingIdentity.js';
import { isLegacyConfiguredBackendSentinelId, readLegacyConfiguredBackendIdFromMetadata } from './compat/legacyConfiguredBackend.js';
import { getAgentResumeConfig } from './manifest.js';
import { resolveCanonicalAgentIdFromFlavor } from './resolveAgentIdFromFlavor.js';
import {
  AgentExecutionTargetV1Schema,
  AgentExecutionTargetV1StoredSchema,
  buildConfiguredAcpAgentSelectionV1,
  isCustomAcpAgentContributionIdentityV1,
  type AgentExecutionTargetV1,
} from '@happier-dev/protocol/agents/executionTargetV1';
import { SessionCreationTagV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { agentRoutingIdAddressesContributionIdentityV1, buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

export {
  normalizeBundledAgentRoutingId,
  resolveBundledAgentIdFromContributionIdentity,
};

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function hasNonEmptyStringField(metadata: Record<string, unknown>, key: string): boolean {
  const raw = metadata[key];
  if (typeof raw !== 'string') return false;
  return raw.trim().length > 0;
}

/**
 * Narrow birth-target projection using the canonical tag and execution-target
 * schemas without pulling the full SessionCreationCorrespondence recipe graph
 * into hot identity-resolution callers.
 */
function readBirthAgentTargetFromCorrespondence(value: unknown): AgentExecutionTargetV1 | null {
  const correspondence = asRecord(value);
  if (!correspondence || correspondence.v !== 1) return null;
  if (!SessionCreationTagV1Schema.safeParse(correspondence.sessionCreationTag).success) return null;
  const recipe = asRecord(correspondence.recipe);
  if (!recipe || !asRecord(recipe.execution) || !asRecord(recipe.organization)) return null;
  const agentTarget = AgentExecutionTargetV1StoredSchema.safeParse(recipe.agentTarget);
  return agentTarget.success ? agentTarget.data : null;
}

/**
 * A declared Session identity is an open Agent contribution identity.
 *
 * Bundled Agent facts remain keyed by `BundledAgentId`; this type is the
 * metadata boundary, where a current installed contribution may legitimately
 * have an id outside that closed generated set.
 */
export type SessionMetadataAgentId = ExternalSessionAgentId;

function normalizeResolvedAgentId(value: unknown): SessionMetadataAgentId | null {
  if (isLegacyConfiguredBackendSentinelId(value)) {
    return null;
  }

  if (typeof value !== 'string') {
    return null;
  }

  const normalized = value.trim();
  return normalized.length > 0 ? normalized : null;
}

export function resolveDeclaredAgentIdFromSessionMetadata(
  metadata: unknown,
  /** Reuse Protocol-admitted evidence: undefined reads metadata; null proves no readable link. */
  admittedLinkedSession?: LinkedExternalSessionV1 | null,
): SessionMetadataAgentId | null {
  const record = asRecord(metadata);
  if (!record) return null;

  const runtimeDescriptor = readRuntimeDescriptorV1FromMetadata(record);
  const runtimeDescriptorProviderId = normalizeResolvedAgentId(runtimeDescriptor?.agentId);
  if (runtimeDescriptorProviderId) {
    return runtimeDescriptorProviderId;
  }

  const linkedAgentId = normalizeResolvedAgentId(
    (admittedLinkedSession === undefined ? readNonAuthoritativeLinkedExternalSessionV1FromMetadata(record) : admittedLinkedSession)?.agentId,
  );
  if (linkedAgentId) {
    return linkedAgentId;
  }

  return null;
}

/** Which evidence tier decided the Agent identity carried by Session metadata. */
export type SessionMetadataAgentIdentityBasis = 'declared' | 'flavor' | 'vendorResumeKey' | 'birth' | 'presentation' | 'none';

/**
 * Canonical Agent-identity reading of Session metadata.
 *
 * Precedence is authority-ordered, not evidence-counting: a declared runtime or
 * linked-external identity wins, then `flavor`, then a flat vendor resume key.
 * Only before a runtime identity exists can the committed birth select its Agent.
 * A record its person's device sealed before the start names none of these; the computer
 * that runs the Session then names the Agent in the shared presentation.
 * Several non-empty flat keys with no
 * higher authority are ambiguous and fail closed rather than silently selecting
 * the first Agent in catalog order.
 *
 * `REQ-STATE-01` keeps active metadata at zero or one non-empty flat key, so a
 * multi-key Session is legacy or corrupt state. Consumers must not treat extra
 * stale keys as a conflict when a higher-authority identity is present — doing
 * so makes such a Session permanently unresumable.
 */
export type SessionMetadataAgentIdentityV1 = Readonly<{
  /** Authoritative Agent, or `null` when identity is unknown or ambiguous. */
  agentId: SessionMetadataAgentId | null;
  basis: SessionMetadataAgentIdentityBasis;
  /** Every bundled Agent whose flat vendor resume key is non-empty, in catalog order. */
  vendorResumeKeyAgentIds: readonly BundledAgentId[];
  /** True when no higher-authority identity exists and several flat keys do. */
  ambiguousVendorResumeKeys: boolean;
}>;

let cachedVendorResumeIdFields: readonly (readonly [BundledAgentId, string])[] | null = null;

function getVendorResumeIdFields(): readonly (readonly [BundledAgentId, string])[] {
  if (cachedVendorResumeIdFields !== null) return cachedVendorResumeIdFields;
  const fields: Array<readonly [BundledAgentId, string]> = [];
  for (const id of AGENT_IDS) {
    const resume = getAgentResumeConfig(id);
    const field = 'vendorResumeIdField' in resume ? resume.vendorResumeIdField ?? null : null;
    if (field) fields.push([id, field]);
  }
  cachedVendorResumeIdFields = fields;
  return fields;
}

function readVendorResumeKeyAgentIds(record: Record<string, unknown>): readonly BundledAgentId[] {
  const agentIds: BundledAgentId[] = [];
  for (const [id, field] of getVendorResumeIdFields()) {
    if (hasNonEmptyStringField(record, field)) agentIds.push(id);
  }
  return agentIds;
}

function resolveFlavorAgentId(flavor: unknown): SessionMetadataAgentId | null {
  const qualifiedFlavor = parseQualifiedPluginContributionKey(flavor);
  return resolveCanonicalAgentIdFromFlavor(flavor)
    ?? (qualifiedFlavor ? buildQualifiedPluginContributionKey(qualifiedFlavor) : null);
}

function resolveSessionMetadataAgentIdentityInternal(
  metadata: unknown,
  admittedLinkedSession: LinkedExternalSessionV1 | null | undefined,
  includeVendorResumeKeyAudit: boolean,
): SessionMetadataAgentIdentityV1 {
  const record = asRecord(metadata);
  if (!record) {
    return { agentId: null, basis: 'none', vendorResumeKeyAgentIds: [], ambiguousVendorResumeKeys: false };
  }

  const vendorResumeKeyAgentIds = includeVendorResumeKeyAudit ? readVendorResumeKeyAgentIds(record) : null;

  const declaredAgentId = resolveDeclaredAgentIdFromSessionMetadata(record, admittedLinkedSession);
  if (declaredAgentId) {
    return {
      agentId: declaredAgentId,
      basis: 'declared',
      vendorResumeKeyAgentIds: vendorResumeKeyAgentIds ?? [],
      ambiguousVendorResumeKeys: false,
    };
  }

  const flavorAgentId = resolveFlavorAgentId(record.flavor);
  if (flavorAgentId) {
    return {
      agentId: flavorAgentId,
      basis: 'flavor',
      vendorResumeKeyAgentIds: vendorResumeKeyAgentIds ?? [],
      ambiguousVendorResumeKeys: false,
    };
  }

  const resolvedVendorResumeKeyAgentIds = vendorResumeKeyAgentIds ?? readVendorResumeKeyAgentIds(record);
  if (resolvedVendorResumeKeyAgentIds.length === 1) {
    return {
      agentId: resolvedVendorResumeKeyAgentIds[0] ?? null,
      basis: 'vendorResumeKey',
      vendorResumeKeyAgentIds: resolvedVendorResumeKeyAgentIds,
      ambiguousVendorResumeKeys: false,
    };
  }

  // Immutable creation provenance selects the first launch, never a later
  // cutover. Keep its basis distinct so launch consumers retain initial choices.
  if (resolvedVendorResumeKeyAgentIds.length === 0
    && !readAcpConfiguredBackendV1FromMetadata(record)
    && !readLegacyConfiguredBackendIdFromMetadata(record)) {
    const birthTarget = readBirthAgentTargetFromCorrespondence(record.sessionCreationCorrespondenceV1);
    if (birthTarget) {
      const identity = birthTarget.identity;
      return {
        agentId: resolveBundledAgentIdFromContributionIdentity(identity) ?? buildQualifiedPluginContributionKey(identity),
        basis: 'birth',
        vendorResumeKeyAgentIds: resolvedVendorResumeKeyAgentIds,
        ambiguousVendorResumeKeys: false,
      };
    }
    const presentedAgentId = normalizeResolvedAgentId(asRecord(record.agentPresentation)?.agentId);
    if (presentedAgentId) {
      return {
        agentId: presentedAgentId,
        basis: 'presentation',
        vendorResumeKeyAgentIds: resolvedVendorResumeKeyAgentIds,
        ambiguousVendorResumeKeys: false,
      };
    }
  }

  return {
    agentId: null,
    basis: 'none',
    vendorResumeKeyAgentIds: resolvedVendorResumeKeyAgentIds,
    ambiguousVendorResumeKeys: resolvedVendorResumeKeyAgentIds.length > 1,
  };
}

export function resolveSessionMetadataAgentIdentity(
  metadata: unknown,
  admittedLinkedSession?: LinkedExternalSessionV1 | null,
): SessionMetadataAgentIdentityV1 {
  return resolveSessionMetadataAgentIdentityInternal(metadata, admittedLinkedSession, true);
}

/**
 * The Agent a Session declares, or `null` when identity is unknown or ambiguous.
 *
 * This is the only Agent-identity reading of Session metadata. Callers own the
 * unknown case explicitly; nothing here substitutes a default Agent, because a
 * substituted identity is indistinguishable from a declared one downstream.
 */
export function resolveAgentIdFromSessionMetadata(
  metadata: unknown,
  admittedLinkedSession?: LinkedExternalSessionV1 | null,
): SessionMetadataAgentId | null {
  return resolveSessionMetadataAgentIdentityInternal(metadata, admittedLinkedSession, false).agentId;
}

/** Shared qualified target projection for already-opened Session metadata. */
export function resolveAgentExecutionTargetFromSessionMetadata(
  metadata: unknown,
  resolvedAgentId?: string | null,
  admittedLinkedSession?: LinkedExternalSessionV1 | null,
): AgentExecutionTargetV1 | null {
  const record = asRecord(metadata);
  if (!record) return null;
  const rawAgent = typeof record.agent === 'string' ? record.agent.trim() : null;
  const agentId = resolvedAgentId === undefined
    ? resolveAgentIdFromSessionMetadata(record, admittedLinkedSession) ?? (isBundledAgentId(rawAgent) ? rawAgent : null)
    : resolvedAgentId;
  const birthTarget = readBirthAgentTargetFromCorrespondence(record.sessionCreationCorrespondenceV1);
  const linked = admittedLinkedSession === undefined ? resolveLinkedExternalSessionMetadataV1(record, 'stored') : null;
  const linkedSession = admittedLinkedSession === undefined ? linked?.ok ? linked.linkedSession : null : admittedLinkedSession;
  const bundledIdentity = agentId && isBundledAgentId(agentId) ? BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[agentId] : null;
  const currentIdentity = bundledIdentity ?? parseQualifiedPluginContributionKey(agentId);
  const matchesCurrentAgent = (identity: { pluginId: string; localId: string }): boolean => currentIdentity
    ? currentIdentity.pluginId === identity.pluginId && currentIdentity.localId === identity.localId
    : !agentId || agentRoutingIdAddressesContributionIdentityV1(agentId, identity);
  const configuredBackend = readAcpConfiguredBackendV1FromMetadata(record);
  if (configuredBackend && !isCustomAcpAgentContributionIdentityV1(currentIdentity)) return null;
  if (isCustomAcpAgentContributionIdentityV1(currentIdentity)) {
    const runtimeDescriptor = readRuntimeDescriptorV1FromMetadata(record);
    if (runtimeDescriptor || configuredBackend) {
      const definitionId = runtimeDescriptor ? runtimeDescriptor.agent.definitionId : configuredBackend?.backendId;
      if (runtimeDescriptor && configuredBackend && definitionId !== configuredBackend.backendId) return null;
      const current = AgentExecutionTargetV1Schema.safeParse({ kind: 'agent', identity: currentIdentity, definitionId });
      return current.success ? current.data : null;
    }
  }
  // Birth is immutable provenance. It may supply a matching configured
  // definition, but cannot select the departing Agent after a cutover.
  const candidate = birthTarget && matchesCurrentAgent(birthTarget.identity)
    ? birthTarget
    : linkedSession?.qualifiedIdentity && matchesCurrentAgent(linkedSession.qualifiedIdentity.agent)
      ? { kind: 'agent' as const, identity: linkedSession.qualifiedIdentity.agent }
      : currentIdentity ? { kind: 'agent' as const, identity: currentIdentity } : null;
  const parsed = AgentExecutionTargetV1Schema.safeParse(candidate);
  if (!parsed.success) return null;
  return parsed.data;
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readBuiltInBackendTarget(backendId: unknown): BackendTargetRefV2 | null {
  const normalized = readNonEmptyString(backendId);
  if (!normalized || !isConcreteLegacyConfiguredBackendId(normalized)) return null;

  try {
    return readBackendTargetRefV2({
      kind: 'backend',
      backendId: normalized,
      sourceKind: 'built_in',
    });
  } catch {
    return null;
  }
}

/** Resolve the Agent address for capability reads from the Session's recorded target. */
export function resolveSessionCapabilityPreviewAgentId(
  metadata: Record<string, unknown> | null | undefined,
): string | null {
  const target = resolveBackendTargetFromSessionMetadata(metadata);
  return target?.sourceKind === 'configured'
    ? buildConfiguredAcpAgentSelectionV1(target.configuredBackendId ?? target.backendId).agentId
    : target?.backendId ?? null;
}

/** The backend target a Session declares, including configured targets from released flavors. */
export function resolveBackendTargetFromSessionMetadata(
  metadata: Record<string, unknown> | null | undefined,
  admittedLinkedSession?: LinkedExternalSessionV1 | null,
): BackendTargetRefV2 | null {
  const legacyBackendId = readLegacyConfiguredAcpBackendId(metadata?.flavor);
  const invalidFlavor = isInvalidNestedLegacyCustomAcpPlaceholder(metadata?.flavor);
  const declaredAgentId = legacyBackendId || invalidFlavor
    ? resolveDeclaredAgentIdFromSessionMetadata(metadata, admittedLinkedSession)
    : null;
  const recordedBackendId = readNonEmptyString(readAcpConfiguredBackendV1FromMetadata(metadata)?.backendId)
    ?? (declaredAgentId ? null : legacyBackendId);
  const target = recordedBackendId ? null : resolveAgentExecutionTargetFromSessionMetadata(metadata, undefined, admittedLinkedSession);
  const configuredBackendId = recordedBackendId
    ?? (target && isCustomAcpAgentContributionIdentityV1(target.identity) ? target.definitionId : undefined);
  if (configuredBackendId) {
    if (!isConcreteLegacyConfiguredBackendId(configuredBackendId)
      || isInvalidNestedLegacyCustomAcpPlaceholder(configuredBackendId)) return null;
    return {
      kind: 'backend',
      backendId: configuredBackendId,
      configuredBackendId,
      sourceKind: 'configured',
    };
  }

  if (declaredAgentId) return readBuiltInBackendTarget(declaredAgentId);
  if (invalidFlavor) return null;
  return readBuiltInBackendTarget(resolveAgentIdFromSessionMetadata(metadata, admittedLinkedSession));
}
