import {
  isAccountCurrentnessChangeV1,
  readConnectedServicesAccountChangeV1,
  TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1,
} from '@happier-dev/protocol/changes';

type SavedSecretRelevantChange = Readonly<{
  kind: string;
  entityId: string;
  hint?: unknown;
}>;

/**
 * One daemon-side decision for changes that can retire Saved Secret material.
 * Team and Group lifecycle shares the existing stable Teams AccountChange.
 */
export function readSavedSecretCatalogInvalidation(
  changes: readonly SavedSecretRelevantChange[],
): Readonly<{ resourceIds?: readonly string[] }> | null {
  const resourceIds = new Set<string>();
  for (const change of changes) {
    if (change.kind === 'savedSecretResource') resourceIds.add(change.entityId);
    else if (change.kind === 'account' && (change.entityId === TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1
      || isAccountCurrentnessChangeV1(change) || readConnectedServicesAccountChangeV1(change))) return {};
  }
  return resourceIds.size > 0 ? { resourceIds: [...resourceIds] } : null;
}
