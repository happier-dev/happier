import { z } from 'zod/mini';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import type { AgentId, BundledAgentId, CanonicalAgentId } from './types.js';
import { AGENT_IDS } from './generated/agentIds.js';
import { mergeAuthoredWithGeneratedAgentFacts, readBundledAgentFact } from './definitions/generatedFacts.js';
import type { AgentSessionModeDescriptor } from '@happier-dev/protocol/plugins/contributions/v2';
import { areSameAgentRoutingIdentity, normalizeBundledAgentRoutingId } from './agentRoutingIdentity.js';
import { resolveAgentIdFromSessionMetadata } from './resolveAgentIdFromSessionMetadata.js';
import { readAcpSessionModeIntentFromMetadata } from './session/state/bindings/sessionModeIntent.js';
import type { SessionMetadata } from '@happier-dev/protocol';
export type { AgentSessionModeDescriptor } from '@happier-dev/protocol/plugins/contributions/v2';

const BoundedIdentifierSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(256)));
const TimestampSchema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)));
const SessionOwnerModeCatalogItemV1Schema = lazyZodSchema(() => z.strictObject({
  id: BoundedIdentifierSchema,
  name: z.string().check(z.trim(), z.minLength(1), z.maxLength(2_000)),
  description: z.optional(z.string().check(z.maxLength(20_000))),
}));
const SessionOwnerModeCatalogV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  agentId: BoundedIdentifierSchema,
  updatedAt: TimestampSchema,
  currentModeId: BoundedIdentifierSchema,
  availableModes: z.array(SessionOwnerModeCatalogItemV1Schema).check(z.maxLength(2_048)),
}));
const SessionOwnerModeCatalogV2Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(2),
  agentId: BoundedIdentifierSchema,
  updatedAt: TimestampSchema,
  currentModeId: z.nullable(BoundedIdentifierSchema),
  availableModes: z.array(SessionOwnerModeCatalogItemV1Schema).check(z.maxLength(2_048)),
}));
const SessionOwnerModeCatalogV1ReadSchema = lazyZodSchema(() => createStoredReadSchema(SessionOwnerModeCatalogV1Schema));
const SessionOwnerModeCatalogV2ReadSchema = lazyZodSchema(() => createStoredReadSchema(SessionOwnerModeCatalogV2Schema));

function normalizeLegacySessionModesV1Record(input: unknown): Record<string, unknown> | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const record = input as Record<string, unknown>;
  const canonicalAgentId = typeof record.agentId === 'string' ? record.agentId.trim() : '';
  const legacyAgentId = typeof record.provider === 'string' ? record.provider.trim() : '';
  if ((!canonicalAgentId && !legacyAgentId) || (canonicalAgentId && legacyAgentId && canonicalAgentId !== legacyAgentId)) {
    return null;
  }
  const { provider: _legacyAgentId, ...rest } = record;
  return { ...rest, agentId: canonicalAgentId || legacyAgentId };
}

/** Narrow local projection matching protocol readSessionModesMetadata without loading sessionMetadataSchemasV1. */
function readSessionModesMetadataLocal(
  metadata: Readonly<Record<string, unknown>> | null | undefined,
): Readonly<{ agentId: string; currentModeId: string | null }> | null {
  if (!metadata) return null;
  if ('sessionModesV2' in metadata) {
    const parsed = SessionOwnerModeCatalogV2ReadSchema.safeParse(metadata.sessionModesV2);
    return parsed.success ? parsed.data : null;
  }
  const rawLegacy = metadata.sessionModesV1 ?? metadata.acpSessionModesV1;
  if (rawLegacy === undefined || rawLegacy === null) return null;
  const parsed = SessionOwnerModeCatalogV1ReadSchema.safeParse(normalizeLegacySessionModesV1Record(rawLegacy));
  return parsed.success ? parsed.data : null;
}

export type AgentSessionModesKind = 'none' | 'acpPolicyPresets' | 'acpAgentModes' | 'staticAgentModes';

export type AgentSessionModeSource = AgentSessionModeDescriptor['source'];

export type AgentSessionModeSemantics = AgentSessionModeDescriptor['semantics'];

/**
 * Session mode surfacing intent for each agent.
 *
 * This is shared between CLI + UI so we can:
 * - keep deprecated alias mapping consistent (`--permission-mode plan` → `--agent-mode plan`)
 * - avoid duplicating “does this agent expose ACP modes?” logic across packages
 */
const AUTHORED_AGENT_SESSION_MODE_DESCRIPTORS = Object.freeze({
} satisfies Partial<Record<CanonicalAgentId, AgentSessionModeDescriptor>>);

export const CANONICAL_AGENT_SESSION_MODE_DESCRIPTORS: Readonly<Record<CanonicalAgentId, AgentSessionModeDescriptor>> =
  mergeAuthoredWithGeneratedAgentFacts<AgentSessionModeDescriptor>({
    authored: AUTHORED_AGENT_SESSION_MODE_DESCRIPTORS,
    label: 'session mode descriptor',
    readGenerated: (definition) => definition.sessionModeDescriptor,
  });

export const AGENT_SESSION_MODE_DESCRIPTORS: Readonly<Record<CanonicalAgentId, AgentSessionModeDescriptor>> = CANONICAL_AGENT_SESSION_MODE_DESCRIPTORS;

function descriptorToSessionModesKind(descriptor: AgentSessionModeDescriptor): AgentSessionModesKind {
  if (descriptor.source === 'provider-native' && descriptor.semantics === 'agent-modes') {
    return 'staticAgentModes';
  }
  if (descriptor.source === 'acp' && descriptor.semantics === 'agent-modes') {
    return 'acpAgentModes';
  }
  if (descriptor.source === 'acp' && descriptor.semantics === 'policy-presets') {
    return 'acpPolicyPresets';
  }
  return 'none';
}

export const CANONICAL_AGENT_SESSION_MODES: Readonly<Record<CanonicalAgentId, AgentSessionModesKind>> = Object.freeze(
  Object.fromEntries(
    AGENT_IDS.map((agentId) => [
      agentId,
      descriptorToSessionModesKind(CANONICAL_AGENT_SESSION_MODE_DESCRIPTORS[agentId]),
    ]),
  ) as Record<CanonicalAgentId, AgentSessionModesKind>,
);

export const AGENT_SESSION_MODES: Readonly<Record<CanonicalAgentId, AgentSessionModesKind>> = CANONICAL_AGENT_SESSION_MODES;

export function getAgentSessionModeDescriptor(agentId: BundledAgentId): AgentSessionModeDescriptor;
export function getAgentSessionModeDescriptor(agentId: AgentId): AgentSessionModeDescriptor | null;
export function getAgentSessionModeDescriptor(agentId: AgentId): AgentSessionModeDescriptor | null {
  return readBundledAgentFact(AGENT_SESSION_MODE_DESCRIPTORS, agentId);
}

export function getAgentSessionModesKind(agentId: BundledAgentId): AgentSessionModesKind;
export function getAgentSessionModesKind(agentId: AgentId): AgentSessionModesKind | null;
export function getAgentSessionModesKind(agentId: AgentId): AgentSessionModesKind | null {
  const descriptor = getAgentSessionModeDescriptor(agentId);
  return descriptor == null ? null : descriptorToSessionModesKind(descriptor);
}

/**
 * Happier's agent mode for a native mode id. A descriptor that declares `agentModeIds` keeps only
 * those ids; any other id (an approval level the permission mapping owns, a persisted override from
 * an earlier build, or a clear) is Build, returned as null. Other agents keep raw native ids.
 */
export function resolveSessionAgentModeId(
  descriptor: AgentSessionModeDescriptor | null | undefined,
  modeId: string | null | undefined,
): string | null {
  const id = typeof modeId === 'string' ? modeId.trim() : '';
  if (!id) return null;
  return !descriptor?.agentModeIds || descriptor.agentModeIds.includes(id) ? id : null;
}

export function resolveSessionModeKind(
  metadata: SessionMetadata | null | undefined,
  readDescriptor?: (agentId: string) => AgentSessionModeDescriptor | null | undefined,
): 'plan' | null {
  if (!metadata) return null;
  const intent = readAcpSessionModeIntentFromMetadata(metadata);
  const observed = intent === null ? readSessionModesMetadataLocal(metadata) : null;
  const modeId = intent === null ? observed?.currentModeId : intent.modeId;
  if (!modeId) return null;

  const agentId = resolveAgentIdFromSessionMetadata(metadata);
  if (!agentId || (observed && !areSameAgentRoutingIdentity(observed.agentId, agentId))) return null;
  const routingId = normalizeBundledAgentRoutingId(agentId);
  const retained = readDescriptor?.(routingId);
  const descriptor = retained === undefined ? getAgentSessionModeDescriptor(routingId) : retained;
  return descriptor?.planModeId === modeId ? 'plan' : null;
}
