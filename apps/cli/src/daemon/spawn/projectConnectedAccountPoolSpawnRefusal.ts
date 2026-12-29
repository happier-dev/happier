import type { SessionSpawnLaunchErrorV1 } from '@happier-dev/protocol/spawnSession';

import type { ConnectedServiceSpawnNoEligibleMemberError } from '@/daemon/connectedServices/resolveConnectedServiceAuthForSpawn';
import { SPAWN_SESSION_ERROR_CODES, type SpawnSessionResult } from '@/session/shared/spawnSessionContract';

export function projectConnectedAccountPoolSpawnRefusal(
    error: ConnectedServiceSpawnNoEligibleMemberError,
): Extract<SpawnSessionResult, { type: 'error' }> & { errorDetail: SessionSpawnLaunchErrorV1 } {
    return {
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
        errorMessage: error.code,
        errorDetail: {
            kind: 'launch_error',
            code: error.failureCause?.code ?? error.code,
            ...(error.failureCause ? { failureCause: error.failureCause } : {}),
            message: error.failureCause?.code === 'usage_limit' ? 'The selected pool has reached its usage limits.'
                : 'No connected account in the selected pool is available.',
            connectedAccountPool: { serviceId: error.serviceId, excluded: [...error.excluded] },
        },
    };
}
