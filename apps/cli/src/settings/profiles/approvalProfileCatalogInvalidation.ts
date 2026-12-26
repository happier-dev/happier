import { artifactKindsMayIncludeKindV1, readArtifactKindsChangeHintV1, type ChangeEntry } from '@happier-dev/protocol/changes';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';

export type ApprovalProfileCatalogInvalidation = Readonly<{ artifactIds?: readonly string[] }>;

/** Shared Artifact kind routing for active and requester-owned approval catalogs. */
export function readApprovalProfileCatalogInvalidation(changes: readonly ChangeEntry[]): ApprovalProfileCatalogInvalidation | null {
  const changed = changes.filter(change => change.kind === 'artifact'
    && artifactKindsMayIncludeKindV1(readArtifactKindsChangeHintV1(change.hint), [APPROVAL_PROFILE_ARTIFACT_KIND_V1]));
  if (!changed.length) return null;
  return changed.every(change => !artifactKindsMayIncludeKindV1(readArtifactKindsChangeHintV1(change.hint), []))
    ? { artifactIds: [...new Set(changed.map(change => change.entityId))] } : {};
}
