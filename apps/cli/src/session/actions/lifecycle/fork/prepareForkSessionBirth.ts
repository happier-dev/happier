import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import {
  buildSessionCreationCorrespondence,
  readSessionCreationCorrespondence,
} from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { readSessionDirectoryKind } from '@happier-dev/protocol/sessions/metadata/directory';
import type { SessionCreationTagV1 } from '@happier-dev/protocol';
import { createManagedSessionDirectories } from '@/session/creation/managedSessionDirectories';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { readForkedSessionPlacement } from '@/session/creation/retainedSessionPlacement';
import type { ForkBackendResolution } from './forkLifecycleTypes';

/** Give managed allocations, children of a Session in a managed target and native children with a launch profile their own birth provenance. */
export function prepareForkSessionBirth(input: Readonly<{
  parentSessionId: string;
  parentMetadata: Record<string, unknown>;
  directory: string;
  spawnNonce: string;
  forkBackendResolution: Pick<ForkBackendResolution, 'agentTarget'>;
}>, nativeLaunch?: Readonly<{
  directory: string;
  profile: Pick<SpawnSessionOptions, 'profileId' | 'secretReferenceOverlay'> | undefined;
  permissionMode?: SpawnSessionOptions['permissionMode'];
}>): Readonly<{ directory: string; directoryKind: 'managed' | 'path'; sessionCreationTag: SessionCreationTagV1 } & Pick<
  SpawnSessionOptions, 'sessionCreationCorrespondence' | 'managedTargetPlacement' | 'managedDirectorySeed' | 'spawnActionContext'
>> | null {
  const correspondence = readSessionCreationCorrespondence(input.parentMetadata);
  const parentRecipe = correspondence?.recipe;
  const inPlaceWorkspace = parentRecipe?.inPlaceWorkspace;
  const managed = inPlaceWorkspace !== undefined || readSessionDirectoryKind(input.parentMetadata) === 'managed';
  // The child's Agent belongs in the parent's managed target too, never on the Machine itself.
  const placement = parentRecipe ? readForkedSessionPlacement(parentRecipe, input.directory) : undefined;
  const agentTarget = input.forkBackendResolution.agentTarget ?? (placement ? parentRecipe?.agentTarget : undefined);
  const admittedPreset = nativeLaunch && (nativeLaunch.profile?.profileId ?? null) === (parentRecipe?.profileId ?? null)
    ? parentRecipe?.admittedPresetSecretBindingsV1 : undefined;
  // A Crew row's Preset is not the parent's own, so only the parent's recipe names it.
  const launchesWithPreset = nativeLaunch?.profile !== undefined || admittedPreset?.presetId !== undefined;
  if (!managed && !placement && (!parentRecipe || !launchesWithPreset || !agentTarget)) return null;

  const sessionCreationTag = deriveSessionCreationTagV1({ callerCreationNamespace: `session.fork:${input.parentSessionId}`, creationKey: input.spawnNonce });
  const directory = nativeLaunch?.directory ?? input.directory;
  const parentMachineId = typeof input.parentMetadata.machineId === 'string' && input.parentMetadata.machineId.trim()
    ? input.parentMetadata.machineId.trim() : parentRecipe?.execution.machineId;
  const machineId = inPlaceWorkspace?.controller.machineId ?? parentMachineId;
  const sessionCreationCorrespondence = parentRecipe && machineId && agentTarget ? buildSessionCreationCorrespondence({
    identity: { sessionCreationTag },
    recipe: {
      execution: { machineId, directory: managed ? { kind: 'managed' } : { kind: 'path', path: directory } },
      organization: { folderId: null, tagIds: [] },
      agentTarget,
      ...nativeLaunch?.profile,
      requestedPermissionMode: nativeLaunch?.permissionMode ?? null,
      ...(parentRecipe.codingPromptBehaviorOverrides !== undefined
        ? { codingPromptBehaviorOverrides: parentRecipe.codingPromptBehaviorOverrides } : {}),
      ...(admittedPreset ? { admittedPresetSecretBindingsV1: admittedPreset } : {}),
      ...(inPlaceWorkspace ? { inPlaceWorkspace } : placement ? { managedTargetPlacement: placement } : {}),
    },
  }) : undefined;
  const birth = {
    sessionCreationTag,
    ...(sessionCreationCorrespondence ? { sessionCreationCorrespondence } : {}),
    ...(placement ? { managedTargetPlacement: placement } : {}),
    ...(launchesWithPreset ? {
      spawnActionContext: { surface: 'rpc' as const, ...(admittedPreset ? { admittedPresetSecretBindingsV1: admittedPreset } : {}) },
    } : {}),
  };
  if (!managed) return { ...birth, directory, directoryKind: 'path' };

  const prepared = createManagedSessionDirectories().prepareForCreation({ sessionCreationTag });
  const base = { ...birth, directory: prepared.directory, directoryKind: 'managed' as const };
  if (placement) return base;
  const sourceSessionCreationTag = correspondence?.sessionCreationTag;
  return {
    ...base,
    managedDirectorySeed: { sourceSessionId: input.parentSessionId, sourcePath: input.directory,
      ...(sourceSessionCreationTag ? { sourceSessionCreationTag } : {}) },
  };
}
