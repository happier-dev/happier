import type { DataView } from '@prisma/client';

import {
    PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1, PrivateBrokerDataViewRunV1Schema, type PrivateBrokerDataViewRunV1,
} from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';
import type { CloudDataViewClaim } from '@/app/automations/automationCloudClaimService';
import { submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { decryptString } from '@/modules/encrypt';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { readScheduledHostedAnalyticsAdmission } from './hostedAnalyticsViewAdmission';
import { sealHostedDataViewRunProjection } from './hostedDataViewRunProjection';
import { PrivateBrokerDataViewResultSchema } from './privateBrokerDataViewResult';

export async function runPrivateHostedDataView(view: DataView, claim: CloudDataViewClaim, env: NodeJS.ProcessEnv, signal: AbortSignal) {
    const refuse = (code: string, cleanupCode?: string) => ({ ok: false as const, code, cleanupCode });
    const homeId = await readCurrentServerIdentityId(env);
    let databaseDefinition: unknown;
    let analyticsAddress: PrivateBrokerDataViewRunV1['analyticsAddress'];
    let analyticsPartitionAccountId: PrivateBrokerDataViewRunV1['analyticsPartitionAccountId'];
    if (view.sourceKind === 'database_query') {
        try {
            databaseDefinition = JSON.parse(decryptString(
                ['storage', 'dataViews', view.accountId, view.id], new Uint8Array(view.hostedSourceCiphertext),
            ));
        } catch {
            return refuse('data_view_source_unavailable');
        }
    } else if (view.sourceKind === 'analytics_view') {
        const admitted = await readScheduledHostedAnalyticsAdmission(view, claim.requesterAccountId, env);
        if (!admitted.ok) return refuse(admitted.code);
        analyticsAddress = admitted.address;
        analyticsPartitionAccountId = admitted.partitionAccountId;
    }
    const input = PrivateBrokerDataViewRunV1Schema.safeParse({
        homeId, accountId: claim.requesterAccountId, automationId: claim.automationId, triggerId: claim.triggerId,
        triggerRevision: claim.causeTriggerRevision, dataViewId: claim.dataViewId, dataViewRevision: claim.dataViewRevision,
        scheduledFor: claim.causeScheduledFor, leaseExpiresAt: claim.leaseExpiresAt.getTime(),
        databaseDefinition, analyticsAddress, analyticsPartitionAccountId,
    });
    if (!input.success) return refuse('data_view_rearm_required');
    const answer = await submitPrivateBrokerRequest(PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1, input.data,
        PrivateBrokerDataViewResultSchema, signal);
    if (!answer.ok) return refuse(answer.errorCode ?? 'broker_operation_unavailable');
    const result = answer.result;
    if (result.kind === 'refusal') return refuse(result.code, result.cleanupCode);
    if (result.kind !== view.sourceKind) return refuse('data_view_rearm_required', result.cleanupCode);
    const projectionCiphertext = sealHostedDataViewRunProjection({ accountId: view.accountId, viewId: view.id }, {
        sourceKind: result.kind, projection: result.projection,
    });
    if (projectionCiphertext.byteLength > view.outputBytesLimit || result.rowCount > view.rowLimit) {
        return refuse('data_view_output_limit_exceeded', result.cleanupCode);
    }
    return { ok: true as const, projectionCiphertext, rowCount: result.rowCount,
        metricSeries: result.metricSeries, cleanupCode: result.cleanupCode };
}
