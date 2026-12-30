import { resolveAgentExecutionTargetFromSessionMetadata, resolveAgentIdFromSessionMetadata, resolveDeclaredAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { buildConfiguredAcpAgentSelectionV1, isCustomAcpAgentContributionIdentityV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { readAcpConfiguredBackendV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/acpConfiguredBackendV1';
import { isInvalidNestedLegacyCustomAcpPlaceholder, readLegacyConfiguredAcpBackendId } from '@happier-dev/protocol/backends/targets/compat/customAcp';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { BackendTargetRefV2, LinkedExternalSessionV1 } from '@happier-dev/protocol';

import { isConcreteLegacyConfiguredBackendId } from '@/session/backendTargets/compat/legacyConfiguredBackend';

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

/** Catalog lookups use bundled Agent ids. A configured backend owns its id separately. */
export function readBuiltInBackendId(target: BackendTargetRefV2 | null): string | null {
  return target?.sourceKind === 'built_in' ? target.backendId : null;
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
