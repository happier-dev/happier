import { BROKER_JOBS_PATH_V1, BrokerJobSuccessV1Schema } from '@happier-dev/protocol/broker/brokerJobV1';
import type { BrokerScheduledJobV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { BrokerDataViewDeliveryResultV1Schema } from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';
import { HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';

import type { CloudDataViewClaim, readHostedDataViewDeliveryForClaim, settleCloudAutomationRun } from '@/app/automations/automationCloudClaimService';
import { submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';

import { sealHostedDataViewRunProjection } from './hostedDataViewRunProjection';

type Delivery = Extract<Awaited<ReturnType<typeof readHostedDataViewDeliveryForClaim>>, { kind: 'broker' }>;
type Settlement = Pick<Parameters<typeof settleCloudAutomationRun>[0], 'outcome' | 'projection'> & { cleanupCode?: string };

function refused(errorCode: string, cleanupCode?: string): Settlement {
    return { outcome: { kind: errorCode === 'broker_operation_outcome_uncertain' ? 'outcome_uncertain' : 'failed', errorCode },
        cleanupCode };
}

export async function runBrokerHostedDataViewDelivery(
    claim: CloudDataViewClaim, delivery: Delivery, env: NodeJS.ProcessEnv, signal: AbortSignal,
): Promise<Settlement> {
    const homeId = await readCurrentServerIdentityId(env);
    if (!homeId) return refused('broker_operation_unavailable');
    const { pin, previousObservation } = delivery;
    const request: BrokerScheduledJobV1 = {
        occurrence: {
            v: 1, brokerId: pin.brokerId, homeId, kind: 'schedule', permission: pin.permission,
            ownerAccountId: claim.requesterAccountId, actionId: HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1,
            scheduledFor: claim.causeScheduledFor,
        },
        input: pin.input,
        ...(previousObservation === null ? {} : { runtime: { previousObservation } }),
    };
    const response = await submitPrivateBrokerRequest(BROKER_JOBS_PATH_V1, request, BrokerJobSuccessV1Schema, signal, env);
    if (!response.ok) {
        const details = response.details;
        const cleanupCode = details && typeof details === 'object' && 'cleanupCode' in details
            && typeof details.cleanupCode === 'string' ? details.cleanupCode : undefined;
        return refused(response.errorCode, cleanupCode);
    }
    const result = BrokerDataViewDeliveryResultV1Schema.safeParse(response.result);
    if (!result.success) return refused('broker_operation_outcome_uncertain');
    const { projection, rowCount, observation, deliveryOutcome, cleanupCode } = result.data;
    const outcome = {
        kind: 'succeeded' as const, alertObservation: observation, deliveryOutcome, errorCode: cleanupCode,
    };
    try {
        return { outcome, cleanupCode, projection: {
            ciphertext: sealHostedDataViewRunProjection({ accountId: claim.requesterAccountId, viewId: claim.dataViewId }, projection),
            rowCount,
        } };
    } catch {
        return { outcome: { ...outcome, errorCode: cleanupCode ?? 'data_view_result_unavailable' }, cleanupCode };
    }
}
