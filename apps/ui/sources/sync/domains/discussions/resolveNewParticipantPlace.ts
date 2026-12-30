import type { DiscussionParticipantPlaceV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';

import { describeMachineStartUnavailable } from '@/components/machines/page/machineStartAvailability';
import { resolvePreferredLaunchMachineId } from '@/components/settings/pickers/resolvePreferredMachineId';
import { isMachineVisibleForLaunchSelection } from '@/sync/domains/machines/identity/filterVisibleMachines';
import { resolveMachineSpawnReadiness } from '@/sync/domains/machines/identity/resolveMachineSpawnReadiness';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { getStorage } from '@/sync/domains/state/storage';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';
import { resolveMachineActionCandidates } from '@/utils/sessions/resolveMachineActionCandidates';

export function resolveNewParticipantLaunchMachines(scope: ServerAccountScope, machines: readonly Machine[] | null): readonly Machine[] {
  return resolveMachineActionCandidates(scope, (machines ?? []).filter(isMachineVisibleForLaunchSelection), { onlineOnly: false });
}

/** `ready`: the Machine can start one now, as far as is known. */
export type NewParticipantPlace = Readonly<{ machineId: string; directory?: string; ready: boolean; unavailableReason?: string }>;

/**
 * Where a new participant starts: the Machine the caller names, else New Session's own order for a start whose
 * Machine nobody chose (online before offline), led by the consumer Session's Machine with its folder. Read once
 * when asked; nothing here subscribes to the Session.
 */
export function resolveNewParticipantPlace(input: Readonly<{
  scope: ServerAccountScope;
  launchMachines: readonly Machine[];
  consumerSessionId?: string | null;
  preferredMachineId?: string | null;
  preferredDirectory?: string;
}>): NewParticipantPlace | null {
  const { scope, launchMachines, consumerSessionId, preferredMachineId, preferredDirectory } = input;
  const { serverId } = scope;
  const session = consumerSessionId
    ? selectHomeQualifiedSession(getStorage().getState(), consumerSessionId, serverId, getActiveServerSnapshot().serverId) : null;
  const metadata = session ? readSessionOwnerMetadataView(session) : null;
  const machineId = launchMachines.find(machine => machine.id === preferredMachineId)?.id
    ?? resolvePreferredLaunchMachineId({ scope, machines: launchMachines, preferredMachineId: metadata?.machineId,
      recentMachinePaths: getStorage().getState().authoringMemory.recentMachinePaths })
    ?? launchMachines[0]?.id;
  const machine = launchMachines.find(candidate => candidate.id === machineId);
  if (!machineId || !machine) return null;
  const readiness = resolveMachineSpawnReadiness({ machine, selectedMachineId: machineId, scope });
  const directory = (machineId === preferredMachineId ? preferredDirectory : undefined)
    ?? (metadata?.machineId === machineId ? metadata.path : undefined);
  return { machineId, ready: readiness.status === 'ready' || readiness.status === 'unknown',
    ...(readiness.status === 'roleInactive'
      ? { unavailableReason: describeMachineStartUnavailable(readiness, getMachineSentenceName(machine)) } : {}),
    ...(directory ? { directory } : {}) };
}

export function projectNewParticipantPlace(place: NewParticipantPlace): DiscussionParticipantPlaceV1 {
  const { machineId, directory } = place;
  return { machineId, directory: directory ? { kind: 'path', path: directory } : { kind: 'managed' } };
}
