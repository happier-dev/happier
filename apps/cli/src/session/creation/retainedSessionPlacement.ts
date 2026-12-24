import type { SessionCreationCorrespondenceV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import type { SessionManagedTargetPlacementV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';
import { isManagedWorkspaceRefV2, type WorkspaceAddressV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

type PlacementRecipe = Pick<SessionCreationCorrespondenceV1['recipe'], 'managedCreation' | 'projectFilesOrigin' | 'projectFilesSource' | 'projectFiles'>;

/** The placement a sandbox chosen by Machine policy or a preset gives its Session, read from the Session's own record. */
export function placementFromManagedCreation(recipe: PlacementRecipe & Required<Pick<PlacementRecipe, 'managedCreation'>>,
  directory: string): SessionManagedTargetPlacementV1 {
  const { managedCreation, projectFilesSource, projectFilesOrigin, projectFiles } = recipe;
  return {
    managedId: managedCreation.managedId, workspaceRoot: directory,
    ...(projectFilesSource ? { projectFilesSource } : {}),
    ...(projectFilesOrigin && !isManagedWorkspaceRefV2(projectFilesOrigin.sourceWorkspace)
      && (projectFilesSource || projectFilesOrigin.contentPolicyDigest)
      ? { projectFilesSourceWorkspace: projectFilesOrigin.sourceWorkspace } : {}),
    ...(projectFiles ? { projectFiles } : {}),
  };
}

/** Where a Session started in a managed target goes on when it is opened again; undefined when it ran on the Machine itself. */
export function readRetainedSessionPlacement(recipe: SessionCreationCorrespondenceV1['recipe'], directory: string,
  /** What this launch brings along, such as the source folder a first attempt had already opened. */
  launchPlacement?: SessionManagedTargetPlacementV1): SessionManagedTargetPlacementV1 | undefined {
  const { inPlaceWorkspace, managedCreation, managedCreationOrigin } = recipe;
  if (inPlaceWorkspace) return { managedId: inPlaceWorkspace.managedId, workspaceRoot: inPlaceWorkspace.rootPath };
  if (recipe.managedPlacementEnded) return undefined;
  if (recipe.managedTargetPlacement) return recipe.managedTargetPlacement;
  // Without an origin the managed computer runs the Session itself, and its own daemon needs no placement.
  if (!managedCreation || !managedCreationOrigin) return launchPlacement;
  return launchPlacement?.managedId === managedCreation.managedId ? launchPlacement
    : placementFromManagedCreation({ ...recipe, managedCreation }, directory);
}

/**
 * Where a fork goes on: beside its parent, in the files the parent works in there. A copy of a local folder is found
 * again by that folder; a clone or a selected source belongs to the parent, so the child names the place itself.
 */
export function readForkedSessionPlacement(recipe: SessionCreationCorrespondenceV1['recipe'], directory: string): SessionManagedTargetPlacementV1 | undefined {
  const placement = readRetainedSessionPlacement(recipe, directory);
  if (!placement || recipe.inPlaceWorkspace) return placement;
  const { managedGitCheckout: checkout } = recipe;
  const origin = placement.projectFilesSourceWorkspace ? recipe.projectFilesOrigin : undefined;
  const isHere = (workspace: WorkspaceAddressV2 | undefined) => workspace !== undefined && isManagedWorkspaceRefV2(workspace)
    && workspace.managedId === placement.managedId;
  const root = isHere(checkout?.targetWorkspace) ? checkout?.checkoutPath : isHere(origin?.targetWorkspace) ? origin?.targetWorkspace.rootPath : undefined;
  return root === undefined ? placement : { managedId: placement.managedId, workspaceRoot: root, projectFiles: { kind: 'none' } };
}
