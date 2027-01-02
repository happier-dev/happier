import type { BackendTargetRefV2 } from '@happier-dev/protocol';

export { resolveBackendTargetFromSessionMetadata, resolveSessionCapabilityPreviewAgentId } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';

/** Catalog lookups use bundled Agent ids. A configured backend owns its id separately. */
export function readBuiltInBackendId(target: BackendTargetRefV2 | null): string | null {
  return target?.sourceKind === 'built_in' ? target.backendId : null;
}
