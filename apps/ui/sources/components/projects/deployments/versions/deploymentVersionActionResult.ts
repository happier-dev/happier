import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { DEPLOYMENT_VERSION_STEP_CHECK_UNAVAILABLE_REASON_V1, DEPLOYMENT_VERSION_STEP_UNAVAILABLE_REASON_V1, DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1 } from '@happier-dev/protocol/deployments/deploymentVersionRefusalsV1';
import { isActionOutcomeUnknownErrorCodeV1, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { DeploymentVersionEffectResult, DeploymentVersionRefusal } from './deploymentVersionViews';

/** The answers of the Home that have words of their own on a site's page. */
const REFUSALS: Readonly<Record<string, DeploymentVersionRefusal>> = {
    deployment_access_denied: 'noRight',
    [DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1]: 'testRunning',
    [DEPLOYMENT_VERSION_STEP_CHECK_UNAVAILABLE_REASON_V1]: 'stepCheckAway',
    [DEPLOYMENT_VERSION_STEP_UNAVAILABLE_REASON_V1]: 'unavailable',
    // The Home reads what was counted so far before it starts anew; without it nothing is changed.
    hosted_analytics_writes_pending: 'writesPending',
    analytics_store_unavailable: 'numbersAway',
    deployment_content_unavailable: 'unavailable',
    deployment_unavailable: 'unavailable',
};

export function readDeploymentVersionRefusal(code: string | undefined): DeploymentVersionRefusal | undefined {
    return code === undefined ? undefined : REFUSALS[code];
}

export async function settleDeploymentVersionActionResult(result: ActionExecuteResult,
    refresh: () => Promise<void>, validateOutput?: (output: unknown) => boolean): Promise<DeploymentVersionEffectResult> {
    if (result.ok) {
        const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
        if (approval.success) return { status: 'approval', approvalId: approval.data.artifactId, approval: approval.data };
        if (validateOutput && !validateOutput(result.result)) {
            const code = 'invalid_action_output';
            return { status: 'failed', code, retryable: false, failure: { ok: false, error: code, errorCode: code } };
        }
        await refresh();
        return { status: 'done' };
    }
    const code = result.errorCode;
    switch (code) {
        case 'deployment_conflict': {
            const detail = readRecord(result.details).reason;
            const reason = typeof detail === 'string' ? readDeploymentVersionRefusal(detail) : undefined;
            if (reason) return { status: 'refused', reason, code, failure: result };
            await refresh();
            return { status: 'changedMeanwhile', code, failure: result };
        }
        case 'counted_filter_requires_plaintext':
            return { status: 'refused', reason: 'countedFilterRequiresPlaintext', code, failure: result };
        default: {
            const reason = readDeploymentVersionRefusal(code);
            if (reason) return { status: 'refused', reason, code, failure: result };
            if (result.effectAttempted !== false && (result.effectAttempted === true || isActionOutcomeUnknownErrorCodeV1(code))) {
                await refresh();
                return { status: 'answerLost', code, failure: result };
            }
            return { status: 'failed', code, retryable: readRecord(result.details).retryable === true, failure: result };
        }
    }
}
