import type { WorkspaceSyncSeedCarrierV1 } from '@happier-dev/protocol/socketRpc';

import type { WorkspaceSyncSeedAdmission } from '@/app/auth/externalActionExecutionAuthorization';
import { mintAdmittedFiniteTransferCarrier } from './mintAdmittedFiniteTransferCarrier';

/** The admitted seed owns filesystem authority. This grant opens its existing transfer carrier. */
export async function mintWorkspaceSyncSeedCarrier(
    { writer, physicalTarget, carrierPublicKey }: WorkspaceSyncSeedAdmission,
): Promise<WorkspaceSyncSeedCarrierV1 | undefined> {
    if (!carrierPublicKey) return undefined;
    return mintAdmittedFiniteTransferCarrier({ exporter: writer, receiver: physicalTarget, carrierPublicKey });
}
