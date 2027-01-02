import type { SessionExecutionTargetV1 } from '@happier-dev/protocol/sessions/creation/sessionExecutionTargetV1';

import { isServerProfileHomeIdentity } from '@/server/serverProfiles';

/** Whether a target from the App names this daemon. The App knows the Home by its portable id, the daemon by its saved profile. */
export async function namesStageExecutionTarget(
  named: SessionExecutionTargetV1,
  own: SessionExecutionTargetV1,
): Promise<boolean> {
  return named.machineId === own.machineId && await isServerProfileHomeIdentity(own.serverId, named.serverId);
}
