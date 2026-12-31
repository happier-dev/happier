import type { AgentId, BundledAgentId, CanonicalAgentId, PermissionMode } from './types.js';
import { AGENT_IDS } from './generated/agentIds.js';
import { mergeAuthoredWithGeneratedAgentFacts, readBundledAgentFact } from './definitions/generatedFacts.js';
import type { AgentSessionModeDescriptor } from '@happier-dev/protocol/plugins/contributions/v2';
import { resolvePermissionPrivilegeOrdinal } from './permissions/privilege.js';
import { areSameAgentRoutingIdentity, normalizeBundledAgentRoutingId } from './agentRoutingIdentity.js';
import { resolveAgentIdFromSessionMetadata } from './resolveAgentIdFromSessionMetadata.js';
import { readAcpSessionModeIntentFromMetadata } from './session/state/bindings/sessionModeIntent.js';
import { readSessionModesMetadataLocal } from './session/controls/sessionModesRead.js';
import type { SessionMetadata } from '@happier-dev/protocol';
import { resolveEffectivePermissionMode } from '@happier-dev/protocol/actions/permissionPrivilege';
export type { AgentSessionModeDescriptor } from '@happier-dev/protocol/plugins/contributions/v2';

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
 * A mode that also approves actions counts only while the permission mode is at least as permissive.
 */
export function resolveSessionAgentModeId(
  descriptor: AgentSessionModeDescriptor | null | undefined,
  modeId: string | null | undefined,
  permissionMode: string | null | undefined,
): string | null {
  const id = typeof modeId === 'string' ? modeId.trim() : '';
  if (!id) return null;
  const requiredPermissionMode = descriptor?.modePermissionModes?.[id];
  if (requiredPermissionMode && (resolvePermissionPrivilegeOrdinal(permissionMode ?? 'default') ?? 0)
    < (resolvePermissionPrivilegeOrdinal(requiredPermissionMode) ?? 0)) return null;
  return !descriptor?.agentModeIds || descriptor.agentModeIds.includes(id) ? id : null;
}

/** The current Agent's advertised modes. Null means its catalog is still unknown. */
export function readSessionModeActionCatalog(
  metadata: Readonly<Record<string, unknown>> | null | undefined,
) {
  const agentId = resolveAgentIdFromSessionMetadata(metadata);
  if (!agentId) return null;
  const descriptor = getAgentSessionModeDescriptor(normalizeBundledAgentRoutingId(agentId));
  if (descriptor && descriptorToSessionModesKind(descriptor) === 'none') return [];

  const observed = readSessionModesMetadataLocal(metadata);
  if (!observed || !areSameAgentRoutingIdentity(observed.agentId, agentId)) return null;
  const permissionMode = typeof metadata?.permissionMode === 'string' ? metadata.permissionMode : null;
  return observed.availableModes.filter(option => resolveSessionAgentModeId(descriptor, option.id, permissionMode) !== null);
}

export type SessionModeKind = 'plan' | 'ask-first';

export function applySessionModePermissionCeiling(
  permissionMode: PermissionMode,
  sessionModeKind: SessionModeKind | null | undefined,
): PermissionMode {
  if (sessionModeKind === 'plan' && permissionMode !== 'read-only') return 'plan';
  if (sessionModeKind !== 'ask-first') return permissionMode;
  const resolved = resolveEffectivePermissionMode({ currentMode: permissionMode, admittedPermissionCeiling: 'default' });
  return resolved.ok ? resolved.effectiveMode : permissionMode;
}

/** The native mode id that the Agent declares to have Plan semantics. */
export function resolveSessionPlanModeId(
  agentId: string,
  descriptor?: AgentSessionModeDescriptor | null,
): string | null {
  const resolved = descriptor === undefined
    ? getAgentSessionModeDescriptor(normalizeBundledAgentRoutingId(agentId))
    : descriptor;
  return resolved?.planModeId ?? null;
}

export function resolveSessionModeKind(
  metadata: SessionMetadata | null | undefined,
  readDescriptor?: (agentId: string) => AgentSessionModeDescriptor | null | undefined,
  phase: 'current' | 'after-plan' = 'current',
): SessionModeKind | null {
  if (!metadata) return null;
  const intent = readAcpSessionModeIntentFromMetadata(metadata);
  const agentId = resolveAgentIdFromSessionMetadata(metadata);
  if (!agentId) return null;
  const routingId = normalizeBundledAgentRoutingId(agentId);
  const retained = readDescriptor?.(routingId);
  const descriptor = retained === undefined ? getAgentSessionModeDescriptor(routingId) : retained;
  const planModeId = resolveSessionPlanModeId(routingId, descriptor);
  // Start uses the mode the saved Plan displaced. An observed Plan has no saved resume mode.
  const modeId = phase === 'after-plan' && planModeId && intent?.modeId === planModeId
    ? intent.resumeModeId
    : intent?.modeId;
  if (modeId === 'ask-first' && descriptor?.source === 'provider-native' && descriptor.semantics === 'agent-modes') {
    return 'ask-first';
  }
  if (!planModeId) return null;
  if (modeId === planModeId) return 'plan';
  if (phase === 'after-plan') return null;
  const observed = readSessionModesMetadataLocal(metadata);
  // The Agent can enter Plan by itself after a mode was chosen here. Only its later report counts, and a
  // report that it left Plan never ends a chosen Plan.
  return observed?.currentModeId === planModeId && areSameAgentRoutingIdentity(observed.agentId, agentId)
    && (intent === null || observed.updatedAt > intent.updatedAt) ? 'plan' : null;
}
