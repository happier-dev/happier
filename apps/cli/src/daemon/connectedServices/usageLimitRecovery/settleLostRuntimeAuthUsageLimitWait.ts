import type { RuntimeAuthRecoveryScheduler } from '@/daemon/connectedServices/runtimeAuth/RuntimeAuthRecoveryScheduler';
import { resolveMachineControlLocalityProof } from '@/session/machineControlLocality';
import { readSessionOwnerLocality } from '@/session/transport/encryption/sessionEncryptionContext';

import { cancelStoredSessionUsageLimitWait } from './explicitStop';

/**
 * Ends the wait of a connected account's recovery that this computer no longer has on record:
 * nothing else would end it, and the Home would go on holding the Session's messages for it.
 */
export async function settleLostRuntimeAuthUsageLimitWait(input: Readonly<{
  sessionId: string;
  retired?: Readonly<{ attemptId: string; reason: string }>;
  recordedRecoveries: Pick<RuntimeAuthRecoveryScheduler, 'readForSession'>;
  machine: Readonly<{ id: string; host: string | null; homeDir: string | null }>;
}> & Pick<Parameters<typeof cancelStoredSessionUsageLimitWait>[0], 'credentials' | 'mutationCustody'>): Promise<void> {
  const { sessionId, credentials, mutationCustody, machine } = input;
  await cancelStoredSessionUsageLimitWait({ sessionId, credentials, mutationCustody,
    ...(input.retired ? { reason: input.retired.reason } : {}),
    shouldCancel: async ({ recovery, metadata, rawSession }) => {
      const attemptId = recovery.runtimeAuthRecoveryAttemptId;
      if (!attemptId || (input.retired && input.retired.attemptId !== attemptId)
        || input.recordedRecoveries.readForSession(sessionId).some(recorded => recorded.attemptId === attemptId)) return false;
      const locality = readSessionOwnerLocality({ metadata, rawSession });
      return locality !== null && await resolveMachineControlLocalityProof({ credentials,
        sessionMachineId: locality.machineId, sessionHost: locality.host, sessionHomeDir: locality.homeDir,
        currentMachineId: machine.id, currentMachineHost: machine.host, currentMachineHomeDir: machine.homeDir }) !== null;
    } });
}
