import { isSessionModelRefSourceBound } from '@happier-dev/protocol/providers/selection/v2';
import type { DaemonProviderModelProjectionResponseV1 } from '@happier-dev/protocol/rpc/providers';
import type { AgentModelDescriptor } from '@happier-dev/protocol/models/descriptor';

/** Native pickers and Run admission consume the selected source's observed facts. */
export function projectObservedNativeModelCatalog(projection: DaemonProviderModelProjectionResponseV1, agentTargetKey: string): Readonly<{
  availableModels: readonly AgentModelDescriptor[];
  supportsFreeform: boolean;
  refreshError?: true;
}> | null {
  if (projection.status !== 'success' || projection.agentTargetKey !== agentTargetKey
    || projection.groups.length === 0 || !projection.groups.every(group => group.catalogObserved === true)) return null;
  const rows = projection.groups.flatMap(group => group.rows.filter(row =>
    !isSessionModelRefSourceBound(row.ref) && row.compatibility.result.status !== 'incompatible'));
  const models = new Map(rows.map(row => [row.ref.modelId, { ...row.descriptor, id: row.ref.modelId }] as const));
  return { availableModels: [...models.values()],
    supportsFreeform: projection.groups.some(group => group.supportsFreeformModelIds),
    ...(rows.some(row => row.catalog.stale) ? { refreshError: true } : {}) };
}
