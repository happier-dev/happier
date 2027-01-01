import { EncryptedHostedDataViewBrokerReviewV1Schema, type HomeViewCheckInvestigationV1 } from '@happier-dev/protocol/dataViews/homeViewCheckV1';
import { BROKER_JOBS_PATH_V1, BrokerJobSuccessV1Schema } from '@happier-dev/protocol/broker/brokerJobV1';
import type { BrokerScheduledJobV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { BROKER_DATA_VIEW_READING_QUERY_PARAM_V1, BrokerDataViewDeliveryResultV1Schema, projectBrokerDataViewReadingV1,
    BrokerDataViewPrivateAlertResultV1Schema, BrokerDataViewSealedReadingV1Schema, type BrokerDataViewPrivateAlertResultV1 } from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';
import { WorkflowCheckReadingV1Schema } from '@happier-dev/protocol/workflows/workflowReadingV1';
import { HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';

import type { CloudDataViewClaim, readHostedDataViewDeliveryForClaim, settleCloudAutomationRun } from '@/app/automations/automationCloudClaimService';
import { submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';

import { retainSealedHostedDataViewRunProjection, sealHostedDataViewRunProjection } from './hostedDataViewRunProjection';

type Delivery = Extract<Awaited<ReturnType<typeof readHostedDataViewDeliveryForClaim>>, { kind: 'broker' }>;
type Settlement = Pick<Parameters<typeof settleCloudAutomationRun>[0], 'outcome' | 'projection' | 'reading' | 'sealedReading' | 'investigation'> & {
    cleanupCode?: string;
    privateAlertDecision?: BrokerDataViewPrivateAlertResultV1['decision'];
    privateAlertFacts?: BrokerDataViewPrivateAlertResultV1['facts'];
    privateAlertMetricCurve?: BrokerDataViewPrivateAlertResultV1['metricCurve'];
    privateAlertChannelDelivered?: boolean;
    privateAlertMissingUpdatesSince?: number;
    privateAlertCrossings?: readonly number[];
};

function retainCrossing(
    mode: 'plain' | 'e2ee', answer: BrokerDataViewPrivateAlertResultV1['investigation'], delivery: Delivery,
): HomeViewCheckInvestigationV1 | undefined {
    if (!answer) return;
    if (answer.evidence.t === 'plain') {
        if (mode === 'plain') return { at: answer.at, evidence: answer.evidence };
        return;
    }
    if (mode !== 'e2ee' || !delivery.brokerDeliveryReview) return;
    let review: unknown;
    try { review = JSON.parse(delivery.brokerDeliveryReview); } catch { return; }
    const envelope = EncryptedHostedDataViewBrokerReviewV1Schema.safeParse(review);
    if (!envelope.success) return;
    return { at: answer.at, evidence: { ...answer.evidence, key: {
        kind: 'broker_review', permissionId: delivery.pin.permission.permissionId, reviewCiphertext: envelope.data.c,
    } } };
}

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
    const mode = delivery.plainName === undefined ? 'e2ee' : 'plain';
    const response = await submitPrivateBrokerRequest(BROKER_JOBS_PATH_V1, request, BrokerJobSuccessV1Schema, signal, env,
        new URLSearchParams({ [BROKER_DATA_VIEW_READING_QUERY_PARAM_V1]: mode }));
    if (!response.ok) {
        const details = response.details && typeof response.details === 'object' ? response.details : {};
        const cleanupCode = 'cleanupCode' in details && typeof details.cleanupCode === 'string' ? details.cleanupCode : undefined;
        const reading = 'reading' in details ? WorkflowCheckReadingV1Schema.safeParse(details.reading).data : undefined;
        const sealedReading = 'sealedReading' in details ? BrokerDataViewSealedReadingV1Schema.safeParse(details.sealedReading).data : undefined;
        const availability = 'alertAvailability' in details
            ? BrokerDataViewPrivateAlertResultV1Schema.safeParse(details.alertAvailability).data : undefined;
        const failure = refused(response.errorCode, cleanupCode);
        return { ...failure,
            ...(availability?.decision === 'recordAvailability' ? {
                outcome: { ...failure.outcome, alertObservation: availability.observation },
                privateAlertMissingUpdatesSince: availability.missingUpdatesSince,
            } : {}),
            ...(reading === undefined ? {} : { reading: projectBrokerDataViewReadingV1(reading, mode) }),
            ...(sealedReading === undefined ? {} : { sealedReading }) };
    }
    const result = BrokerDataViewDeliveryResultV1Schema.safeParse(response.result);
    if (!result.success) return refused('broker_operation_outcome_uncertain');
    const retainProjection = (
        settlement: Settlement & { outcome: Extract<Settlement['outcome'], { kind: 'succeeded' }> },
        result: NonNullable<BrokerDataViewPrivateAlertResultV1['runProjection']>,
    ): Settlement => {
        try {
            return { ...settlement, projection: {
                ciphertext: sealHostedDataViewRunProjection({ accountId: claim.requesterAccountId, viewId: claim.dataViewId }, result.projection),
                rowCount: result.rowCount,
            } };
        } catch {
            return { ...settlement, outcome: { ...settlement.outcome,
                errorCode: settlement.outcome.errorCode ?? 'data_view_result_unavailable' } };
        }
    };
    if ('decision' in result.data) {
        const { decision, observation, facts, metricCurve, channel, cleanupCode, runProjection, reading, sealedReading, missingUpdatesSince, crossings, investigation } = result.data;
        const privateAlertChannelDelivered = channel && channel.kind === 'delivered';
        const plain = mode === 'plain';
        const outcome: Settlement['outcome'] = channel?.kind === 'failed'
            ? { ...refused(channel.code).outcome, alertObservation: observation }
            : { kind: 'succeeded', alertObservation: observation, errorCode: cleanupCode,
                deliveryOutcome: privateAlertChannelDelivered ? 'delivered' : decision === 'cooldown' ? 'cooldown' : undefined };
        const retainedCrossing = retainCrossing(mode, investigation, delivery);
        const settlement = {
            outcome, cleanupCode, privateAlertDecision: decision, privateAlertChannelDelivered,
            privateAlertMissingUpdatesSince: missingUpdatesSince,
            privateAlertCrossings: crossings,
            ...(retainedCrossing === undefined ? {} : { investigation: retainedCrossing }),
            ...(reading === undefined ? {} : { reading: projectBrokerDataViewReadingV1(reading, mode) }),
            ...(sealedReading === undefined ? {} : { sealedReading }),
            ...(facts && plain ? { privateAlertFacts: facts } : {}),
            ...(metricCurve && plain ? { privateAlertMetricCurve: metricCurve } : {}),
        };
        return plain && runProjection && outcome.kind === 'succeeded'
            ? retainProjection({ ...settlement, outcome }, runProjection) : settlement;
    }
    if ('kind' in result.data) {
        const { cleanupCode } = result.data;
        const settlement = { outcome: { kind: 'succeeded' as const, errorCode: cleanupCode }, cleanupCode };
        if ('projection' in result.data) return retainProjection(settlement, result.data);
        try {
            return { ...settlement, projection: {
                ciphertext: retainSealedHostedDataViewRunProjection(
                    { accountId: claim.requesterAccountId, viewId: claim.dataViewId }, result.data.sealedProjection),
                rowCount: 0,
            } };
        } catch {
            return refused('data_view_result_unavailable', cleanupCode);
        }
    }
    const { projection, observation, deliveryOutcome, cleanupCode } = result.data;
    if (!projection.reportSnapshot) return refused('data_view_rearm_required', cleanupCode);
    return retainProjection({ outcome: { kind: 'succeeded', alertObservation: observation, deliveryOutcome, errorCode: cleanupCode },
        cleanupCode }, result.data);
}
