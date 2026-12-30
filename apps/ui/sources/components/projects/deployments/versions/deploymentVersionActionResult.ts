import { DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { ActionApprovalRequestCreatedResultSchema, isActionOutcomeUnknownErrorCodeV1, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { DeploymentVersionEffectResult } from './deploymentVersionViews';

export async function settleDeploymentVersionActionResult(result: ActionExecuteResult,
    refresh: () => Promise<void>, validateOutput?: (output: unknown) => boolean): Promise<DeploymentVersionEffectResult> {
    if (result.ok) {
        const approval = ActionApprovalRequestCreatedResultSchema.safeParse(result.result);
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
        case 'deployment_conflict':
            if (readRecord(result.details).reason === DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1) {
                return { status: 'refused', reason: 'testRunning', code, failure: result };
            }
            await refresh();
            return { status: 'changedMeanwhile', code, failure: result };
        case 'counted_filter_requires_plaintext':
            return { status: 'refused', reason: 'countedFilterRequiresPlaintext', code, failure: result };
        case 'deployment_access_denied':
            return { status: 'refused', reason: 'noRight', code, failure: result };
        // The Home reads what was counted so far before it starts anew; without it nothing is changed.
        case 'hosted_analytics_writes_pending':
            return { status: 'refused', reason: 'writesPending', code, failure: result };
        case 'analytics_store_unavailable':
            return { status: 'refused', reason: 'numbersAway', code, failure: result };
        case 'deployment_content_unavailable':
        case 'deployment_unavailable':
            return { status: 'refused', reason: 'unavailable', code, failure: result };
        default:
            if (result.effectAttempted !== false && (result.effectAttempted === true || isActionOutcomeUnknownErrorCodeV1(code))) {
                await refresh();
                return { status: 'answerLost', code, failure: result };
            }
            return { status: 'failed', code, retryable: readRecord(result.details).retryable === true, failure: result };
    }
}
