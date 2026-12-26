export const ARTIFACT_FOLDER_CREATE_ACTION_ID_V1 = 'artifact.folders.create';
export const ARTIFACT_FOLDER_SET_ACTION_ID_V1 = 'artifact.folder.set';

export const ARTIFACT_FOLDER_ACTION_IDS_V1 = [
  'artifact.folders.list', 'artifact.folders.read',
  ARTIFACT_FOLDER_CREATE_ACTION_ID_V1, 'artifact.folders.rename', 'artifact.folders.move', 'artifact.folders.delete', ARTIFACT_FOLDER_SET_ACTION_ID_V1,
] as const;
export type ArtifactFolderActionIdV1 = typeof ARTIFACT_FOLDER_ACTION_IDS_V1[number];
export function isArtifactFolderActionIdV1(value: string): value is ArtifactFolderActionIdV1 {
  return (ARTIFACT_FOLDER_ACTION_IDS_V1 as readonly string[]).includes(value);
}

export const SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1 = {
  list: 'artifact.folders.shared.list',
  create: 'artifact.folders.shared.create',
  reparent: 'artifact.folders.shared.reparent',
  listGrants: 'artifact.folders.shared.grants.list',
  setGrant: 'artifact.folders.shared.grants.set',
  removeGrant: 'artifact.folders.shared.grants.remove',
  readPlacement: 'artifact.folders.shared.placement.read',
  previewPlacement: 'artifact.folders.shared.placement.preview',
  setPlacement: 'artifact.folders.shared.placement.set',
} as const;

export type SharedArtifactFolderActionIdV1 = typeof SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1[keyof typeof SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1];
const sharedArtifactFolderActionIds: ReadonlySet<string> = new Set(Object.values(SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1));

export function isSharedArtifactFolderActionIdV1(value: string): value is SharedArtifactFolderActionIdV1 {
  return sharedArtifactFolderActionIds.has(value);
}
