import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import type { HookEventEnvelopeV1 } from '@happier-dev/protocol';

import type { ResolvedActivatedHookRegistration } from '@/plugins/projection/registry/types';

type FilterableHookDefinition = Pick<
  ResolvedActivatedHookRegistration['definition'],
  'category' | 'scope' | 'filters'
>;

function normalizeNonEmpty(value: unknown): string | null {
  const normalized = typeof value === 'string' ? value.trim() : '';
  return normalized.length > 0 ? normalized : null;
}

// `happySessionId` is Happier-minted and keeps its canonicalization. `agentSessionId` is minted by
// the Agent and is opaque: folding it through the same trim would make two distinct Agent sessions
// compare equal, so it is matched by exact bytes.
function readEnvelopeSessionIds(envelope: HookEventEnvelopeV1): readonly string[] {
  return [
    normalizeNonEmpty(envelope.happySessionId),
    readNonBlankOpaqueIdentifier(envelope.agentSessionId),
  ].filter((value): value is string => Boolean(value));
}

function readEnvelopeAgentId(envelope: HookEventEnvelopeV1): string | null {
  return normalizeNonEmpty((envelope as { agentId?: unknown }).agentId);
}

function readEnvelopeActionId(envelope: HookEventEnvelopeV1): string | null {
  const payload = envelope.payload;
  if (!payload || typeof payload !== 'object') return null;
  return normalizeNonEmpty((payload as { actionId?: unknown }).actionId);
}

export function matchesActionHookFilter(
  filters: Readonly<{ actionIds?: readonly string[] }> | undefined,
  actionId: string | null | undefined,
): boolean {
  if (!Array.isArray(filters?.actionIds) || filters.actionIds.length === 0) return true;
  const normalizedActionId = normalizeNonEmpty(actionId);
  if (!normalizedActionId) return false;
  for (let i = 0; i < filters.actionIds.length; i += 1) {
    if (normalizeNonEmpty(filters.actionIds[i]) === normalizedActionId) return true;
  }
  return false;
}

export function matchesHookRegistrationFilters(
  envelope: HookEventEnvelopeV1,
  registration: ResolvedActivatedHookRegistration,
): boolean {
  return matchesHookDefinitionFilters(envelope, registration.definition);
}

export function matchesHookDefinitionFilters(
  envelope: HookEventEnvelopeV1,
  definition: FilterableHookDefinition,
): boolean {
  if (definition.category !== envelope.category) return false;
  if (definition.scope !== envelope.scope) return false;

  const filters = definition.filters;
  if (!filters) return true;

  // Retired backend-vocabulary filters fail closed (they no longer exist on the schema).
  const legacyFilters = filters as { providerId?: unknown; backendId?: unknown; backendTargetId?: unknown };
  if (
    normalizeNonEmpty(legacyFilters.providerId)
    || normalizeNonEmpty(legacyFilters.backendId)
    || normalizeNonEmpty(legacyFilters.backendTargetId)
  ) {
    return false;
  }

  const agentIdFilter = normalizeNonEmpty(filters.agentId);
  if (agentIdFilter && agentIdFilter !== readEnvelopeAgentId(envelope)) {
    return false;
  }

  const runtimeTargetIdFilter = normalizeNonEmpty(filters.runtimeTargetId);
  if (runtimeTargetIdFilter && runtimeTargetIdFilter !== normalizeNonEmpty(envelope.backendTarget)) {
    return false;
  }

  if (normalizeNonEmpty(filters.sessionId)) {
    const sessionIds = readEnvelopeSessionIds(envelope);
    if (!sessionIds.includes(normalizeNonEmpty(filters.sessionId)!)) {
      return false;
    }
  }

  if (normalizeNonEmpty(filters.workspaceId) && normalizeNonEmpty(filters.workspaceId) !== normalizeNonEmpty(envelope.workspaceId)) {
    return false;
  }

  if (normalizeNonEmpty(filters.machineId) && normalizeNonEmpty(filters.machineId) !== normalizeNonEmpty(envelope.machineId)) {
    return false;
  }

  if (normalizeNonEmpty(filters.cwdPrefix)) {
    const cwd = normalizeNonEmpty(envelope.cwd);
    if (!cwd || !cwd.startsWith(normalizeNonEmpty(filters.cwdPrefix)!)) {
      return false;
    }
  }

  if (Array.isArray(filters.eventNames) && filters.eventNames.length > 0) {
    const eventNames = filters.eventNames.map((eventName) => normalizeNonEmpty(eventName)).filter((value): value is string => Boolean(value));
    if (!eventNames.includes(envelope.eventId)) {
      return false;
    }
  }

  if (!matchesActionHookFilter(filters, readEnvelopeActionId(envelope))) {
    return false;
  }

  return true;
}
