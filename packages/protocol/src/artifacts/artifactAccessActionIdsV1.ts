
/** Action identity leaf: schema modules and the registry share these constants. */
/** Document grant wire epoch V1. Every identity, mutation and nested object is closed. */
export const ARTIFACT_ACCESS_GRANTS_SET_ACTION_ID_V1 = 'artifact.access.grants.set';
export const ARTIFACT_ACCESS_GRANTS_REMOVE_ACTION_ID_V1 = 'artifact.access.grants.remove';
export const ARTIFACT_ACCESS_ACTION_IDS_V1 = [
  'artifact.access.grants.list', ARTIFACT_ACCESS_GRANTS_SET_ACTION_ID_V1, ARTIFACT_ACCESS_GRANTS_REMOVE_ACTION_ID_V1,
] as const;
