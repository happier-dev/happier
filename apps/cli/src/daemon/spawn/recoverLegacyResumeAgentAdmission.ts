import type { BackendTargetRefV2 } from '@happier-dev/protocol';

import { readAdmittedAgentCatalogSnapshotForRequest, readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { projectUnavailableAgentResumeLaunchError } from '@/plugins/projection/registry/builtIn/enablement';
import { SPAWN_SESSION_ERROR_CODES, type SpawnSessionResult } from '@/session/shared/spawnSessionContract';

type LegacyResumeAgentAdmission =
  | { kind: 'unrecognized' }
  | { kind: 'refreshed' }
  | { kind: 'refused'; error: Extract<SpawnSessionResult, { type: 'error' }> };

/** A legacy resume can reach the daemon before Home plugin admission has recovered. */
export async function recoverLegacyResumeAgentAdmission(
  target: BackendTargetRefV2 | null,
  signal?: AbortSignal,
): Promise<LegacyResumeAgentAdmission> {
  if (target?.sourceKind !== 'built_in') return { kind: 'unrecognized' };
  const unavailable = readCurrentContributionRegistry().unavailableAgentPluginsByBackendId;
  if (!unavailable || !Object.hasOwn(unavailable, target.backendId)) return { kind: 'unrecognized' };

  const current = await readAdmittedAgentCatalogSnapshotForRequest({ pluginId: unavailable[target.backendId].pluginId, signal });
  if (!current) return { kind: 'unrecognized' };
  const refusals = current.unavailableAgentPluginsByBackendId;
  if (!refusals || !Object.hasOwn(refusals, target.backendId)) return { kind: 'refreshed' };

  const errorDetail = projectUnavailableAgentResumeLaunchError(refusals[target.backendId]);
  return { kind: 'refused', error: { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
    errorMessage: errorDetail.message, errorDetail } };
}
