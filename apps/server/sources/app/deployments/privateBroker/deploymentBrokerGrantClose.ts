import {
    BROKER_RENTAL_CLOSE_PREVIEW_PATH_V1, BrokerRentalClosePreviewResponseV1Schema, type BrokerRentalClosePreviewV1,
} from '@happier-dev/protocol/broker/brokerRentalCloseV1';
import type { BrokerJobV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { z } from 'zod/mini';

import {
    DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1, DeploymentBrokerAccountCloseResultV1Schema,
} from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';

import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';

import { readPrivateDeploymentBrokerOrigin, submitPrivateBrokerRequest } from './submitPrivateBrokerOperation';

export async function readBrokerRentalClosePreview(accountId: string, env: NodeJS.ProcessEnv,
    signal: AbortSignal): Promise<BrokerRentalClosePreviewV1 | null> {
    if (!readPrivateDeploymentBrokerOrigin(env)) return null;
    const homeId = await readCurrentServerIdentityId(env);
    if (!homeId) return { kind: 'unavailable', errorCode: 'broker_operation_unavailable' };
    const result = await submitPrivateBrokerRequest(BROKER_RENTAL_CLOSE_PREVIEW_PATH_V1, { homeId, accountId },
        BrokerRentalClosePreviewResponseV1Schema, signal, env);
    return result.ok ? result.rentalClose : { kind: 'unavailable', errorCode: result.errorCode };
}

/**
 * Account erasure participant: the Broker withdraws every grant, credential and Data View arm for this Home and Account.
 * The erasure registry decides when no Broker is configured; once invoked, only the Broker's acknowledgement settles the step.
 */
export async function closeDeploymentBrokerAccount(accountId: string, env: NodeJS.ProcessEnv, rentalPress?: BrokerJobV1): Promise<boolean> {
    const homeId = await readCurrentServerIdentityId(env);
    if (!homeId) return false;
    const result = await submitPrivateBrokerRequest(DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1,
        { operation: 'account.close', homeId, accountId, ...(rentalPress ? { rentalPress } : {}) },
        z.object({ ...DeploymentBrokerAccountCloseResultV1Schema.shape, rentalCleanupPending: z.optional(z.literal(true)) }),
        new AbortController().signal, env);
    return result.ok && !result.rentalCleanupPending;
}
