import * as React from 'react';
import { SessionCreationCorrespondenceV1ReadSchema,
  type SessionManagedCreationV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { useSessionSelector } from '@/sync/store/hooks';

/**
 * The managed resource a Session was born in, from its immutable owner record: a policy sandbox, or the remote
 * workspace checkout it works in place, with where its Agent runs (#890). Display data only.
 */
export type SessionManagedPlace =
  | Readonly<{ kind: 'sandbox'; managedId: string; controllerMachineId: string | null }>
  | Readonly<{ kind: 'workspace'; managedId: string; controllerMachineId: string; agent: 'workspace' | 'controller' }>;

function placeFromOwnerCorrespondence(correspondence: unknown): SessionManagedPlace | null {
  const parsed = SessionCreationCorrespondenceV1ReadSchema.safeParse(correspondence);
  if (!parsed.success) return null;
  const { recipe } = parsed.data;
  const sandbox = recipe.managedCreationOrigin === 'machine_policy' ? recipe.managedCreation : undefined;
  if (sandbox) return { kind: 'sandbox', managedId: sandbox.managedId, controllerMachineId: sandbox.controller?.machineId ?? null };
  const inPlace = recipe.inPlaceWorkspace;
  return inPlace ? { kind: 'workspace', managedId: inPlace.managedId, controllerMachineId: inPlace.controller.machineId,
    agent: inPlace.agent ?? 'workspace' } : null;
}

function placementFromOwnerCorrespondence(correspondence: unknown): SessionManagedCreationV1 | null {
  const parsed = SessionCreationCorrespondenceV1ReadSchema.safeParse(correspondence);
  return parsed.success && parsed.data.recipe.managedCreationOrigin === 'machine_policy'
    ? parsed.data.recipe.managedCreation ?? null : null;
}

/** The retained relationship is display data, never authorization to enter the Sandbox. */
export function readSessionSandboxPlacement(
  session: Parameters<typeof readSessionOwnerMetadataView>[0],
): SessionManagedCreationV1 | null {
  return placementFromOwnerCorrespondence(readSessionOwnerMetadataView(session)?.sessionCreationCorrespondenceV1);
}

/** Only the immutable owner leaf is observed; unrelated Session metadata does not reparse or republish it. */
export function useSessionManagedPlace(sessionId: string, serverId?: string | null): SessionManagedPlace | null {
  const correspondence = useSessionSelector(sessionId, serverId,
    session => session ? readSessionOwnerMetadataView(session)?.sessionCreationCorrespondenceV1 : undefined);
  return React.useMemo(() => placeFromOwnerCorrespondence(correspondence), [correspondence]);
}
