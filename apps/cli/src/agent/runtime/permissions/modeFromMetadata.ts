import type { Metadata, PermissionMode } from '@/api/types';
import { isPermissionMode } from '@/api/types';
import { readAcpSessionModeIntentFromMetadata, resolveModelSelectionIntentFromSessionMetadata, resolvePermissionIntentFromSessionMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import type { SessionModelSelectionIntentV1, SessionOwnerModeCatalogV2 } from '@happier-dev/protocol';
import { readSessionModesMetadata } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { resolveSessionModeKind } from '@happier-dev/agents/sessionModes';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { admitSessionPermissionMode } from './modeCanonical';

/** Leaving Plan after the last answer ended releases the plan, also when that came before this message. */
export function readWorkStartPlanModeUpdatedAt(metadata: Metadata | null | undefined, latestTurnObservedAtMs: number | null | undefined): number {
  return Math.min((metadata ? readAcpSessionModeIntentFromMetadata(metadata)?.updatedAt : undefined) ?? 0, latestTurnObservedAtMs ?? Infinity);
}

export type AdmittedPermissionModeMetadata = Readonly<{ intent: PermissionMode; updatedAt: number }>;

/** "default" clears an override unless the Agent advertises that concrete mode. */
export function resolveSessionModeOverrideValue(
  modeId: string | null | undefined,
  modes: Pick<SessionOwnerModeCatalogV2, 'availableModes'> | null | undefined,
): string {
  return modeId === 'default' && !modes?.availableModes.some(mode => mode.id === 'default')
    ? '' : modeId ?? '';
}

/** These native modes select how to plan. The provider also needs a workspace policy that confines the turn. */
export function requiresReadOnlyPlanWorkspace(agentId: string, metadata: Metadata | null | undefined): boolean {
  return (areSameAgentRoutingIdentity(agentId, 'codex') || areSameAgentRoutingIdentity(agentId, 'opencode'))
    && resolveSessionModeKind(metadata) === 'plan';
}

export function readPermissionModeAdmissionFromMetadataSnapshot(opts: {
  metadata: unknown;
  afterUpdatedAt?: number;
}) {
  const resolved = resolvePermissionIntentFromSessionMetadata(opts.metadata ?? null);
  if (!resolved) return null;
  if (opts.afterUpdatedAt !== undefined && resolved.updatedAt <= opts.afterUpdatedAt) return null;
  // Defensive: keep cli PermissionMode as the runtime gate until the schema is narrowed.
  if (!isPermissionMode(resolved.intent)) return null;
  return { ...admitSessionPermissionMode({ mode: resolved.intent }), updatedAt: resolved.updatedAt };
}

export function resolvePermissionIntentFromMetadataSnapshot(opts: {
  metadata: Metadata | null | undefined;
}): AdmittedPermissionModeMetadata | null {
  const resolved = readPermissionModeAdmissionFromMetadataSnapshot(opts);
  return resolved?.ok ? { intent: resolved.mode, updatedAt: resolved.updatedAt } : null;
}

export function resolveSessionModeOverrideFromMetadataSnapshot(opts: {
  metadata: Metadata | null | undefined;
}): { modeId: string; updatedAt: number } | null {
  const resolvedIntent = readAcpSessionModeIntentFromMetadata((opts.metadata ?? {}) as Metadata);
  const resolved = resolvedIntent
    ? { value: resolvedIntent.modeId ?? '', updatedAt: resolvedIntent.updatedAt }
    : null;
  if (!resolved) return null;
  return {
    modeId: resolveSessionModeOverrideValue(resolved.value, readSessionModesMetadata(opts.metadata)),
    updatedAt: resolved.updatedAt,
  };
}

export function computePendingSessionModeOverrideApplication(opts: {
  metadata: Metadata | null | undefined;
  lastAppliedUpdatedAt: number;
}): { modeId: string; updatedAt: number } | null {
  const resolved = resolveSessionModeOverrideFromMetadataSnapshot({ metadata: opts.metadata });
  if (!resolved) return null;
  if (resolved.updatedAt <= opts.lastAppliedUpdatedAt) return null;
  return resolved;
}

export const resolveAcpSessionModeOverrideFromMetadataSnapshot = resolveSessionModeOverrideFromMetadataSnapshot;
export const computePendingAcpSessionModeOverrideApplication = computePendingSessionModeOverrideApplication;

/**
 * Resolve the canonical model-selection intent only after the owning session target is known.
 * The agents package owns canonical-vs-deployed timestamp precedence and target validation.
 */
export function resolveModelSelectionIntentFromMetadataSnapshot(opts: {
  metadata: Metadata | null | undefined;
  agentTargetKey: string;
}): SessionModelSelectionIntentV1 | null {
  return resolveModelSelectionIntentFromSessionMetadata(
    opts.metadata ?? null,
    opts.agentTargetKey,
  );
}

export function computePendingModelSelectionIntentApplication(opts: {
  metadata: Metadata | null | undefined;
  agentTargetKey: string;
  lastAppliedUpdatedAt: number;
}): SessionModelSelectionIntentV1 | null {
  const resolved = resolveModelSelectionIntentFromMetadataSnapshot({
    metadata: opts.metadata,
    agentTargetKey: opts.agentTargetKey,
  });
  if (!resolved || resolved.updatedAt <= opts.lastAppliedUpdatedAt) return null;
  return resolved;
}
