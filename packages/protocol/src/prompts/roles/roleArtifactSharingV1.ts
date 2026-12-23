import { ROLE_ARTIFACT_KIND_V1 } from '../../artifacts/artifactKindV1.js';
import type { ArtifactSharingKindAdapterV1, ArtifactSharingResourceV1 } from '../../artifacts/artifactSharingV1.js';
import { readStoredRoleBodyV1 } from './roleArtifactV1.js';
import type { RoleActionEntryV1 } from './roleActionsV1.js';

function readRole(resource: ArtifactSharingResourceV1) {
  return resource.header.kind === ROLE_ARTIFACT_KIND_V1 ? readStoredRoleBodyV1(resource.body) : null;
}

export const roleArtifactSharingAdapterV1 = {
  kind: ROLE_ARTIFACT_KIND_V1,
  canShare: (resource: ArtifactSharingResourceV1) => readRole(resource) !== null,
} as const satisfies ArtifactSharingKindAdapterV1;

/** Input is opened through FIN's authorized grant listing, never a foreign Artifact scan. */
export function listSharedRoleArtifactsV1(resources: readonly ArtifactSharingResourceV1[]): RoleActionEntryV1[] {
  return resources.flatMap((resource) => {
    if (resource.access !== 'view' && resource.access !== 'edit' && resource.access !== 'admin') return [];
    const role = readRole(resource);
    if (!role || !resource.revision) return [];
    return [{ roleId: resource.artifactId, role, revision: resource.revision,
      shared: true, viewOnly: resource.access === 'view', migratedFromV0_2: false }];
  });
}
