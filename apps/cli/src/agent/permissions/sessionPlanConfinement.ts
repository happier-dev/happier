import { getAgentSessionModeDescriptor, resolveSessionModeKind } from '@happier-dev/agents/sessionModes';
import { normalizeBundledAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import { readAcpSessionModeIntentFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { applyAcpSessionModeIntentSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';

import { resolveExecutionRunPublicBackendId } from '@/agent/runtime/bridges/executionRun/backendTargets';
import type { HappyMcpSessionClient } from '@/mcp/startHappyServer';

type SessionPlanRuntime = Pick<HappyMcpSessionClient,
  'getBackendTarget' | 'getMetadataSnapshot' | 'updateMetadataAsCurrentPublisher'
  | 'canWriteOwnerMetadata' | 'applySessionPlanConfinement'>;

export function resolveLiveClientAgentId(client: SessionPlanRuntime): string | null {
  const target = client.getBackendTarget?.();
  if (target) return resolveExecutionRunPublicBackendId(target);
  const flavor = client.getMetadataSnapshot?.()?.flavor;
  return typeof flavor === 'string' && flavor.trim().length > 0 ? flavor.trim() : null;
}

export function readSessionPlanModeId(client: SessionPlanRuntime): string | null {
  const agentId = resolveLiveClientAgentId(client);
  return agentId ? getAgentSessionModeDescriptor(normalizeBundledAgentRoutingId(agentId))?.planModeId ?? null : null;
}

/** Use the host's provider entry and publish the exact Session mode it admitted. */
export async function enterSessionPlanConfinement(client: SessionPlanRuntime, modeId: string, prepareContinuation: boolean) {
  if (!client.updateMetadataAsCurrentPublisher || client.canWriteOwnerMetadata?.() === false) return null;
  const confinement = await client.applySessionPlanConfinement?.(modeId, prepareContinuation);
  if (!confinement) return null;
  let updatedAt = Date.now();
  await client.updateMetadataAsCurrentPublisher(current => {
    const replacedModeId = resolveSessionModeKind(current) === 'ask-first' ? readAcpSessionModeIntentFromMetadata(current)?.modeId : null;
    const next = applyAcpSessionModeIntentSessionMetadata(current, {
      v: 1, modeId, updatedAt, ...(replacedModeId ? { resumeModeId: replacedModeId } : {}),
    });
    updatedAt = readAcpSessionModeIntentFromMetadata(next)?.updatedAt ?? updatedAt;
    return next;
  });
  if (typeof confinement === 'function') confinement();
  return { hold: { modeId, updatedAt }, deferredToNextTurn: confinement === 'next_turn' };
}
