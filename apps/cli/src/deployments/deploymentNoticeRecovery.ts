import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    isDeploymentRollbackSourceEligibleV1,
    type DeploymentEnvironmentDetailV1,
    type DeploymentReceiptDetailV1,
    type DeploymentReceiptHeaderV1,
} from '@happier-dev/deployments/contracts/v1';
import { deploymentRevisionLabelV1, projectDeploymentReceiptSourceFactsV1, projectDeploymentReceiptFactsV1 } from '@happier-dev/deployments';
import { DEPLOYMENT_ROLLBACK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import type { AccountNoticeRecoveryChoiceV1 } from '@happier-dev/protocol/activity/accountNoticeRecoveryV1';
import { logger } from '@/ui/logger';

function isOlderThanReceipt(candidate: DeploymentReceiptHeaderV1, receipt: DeploymentReceiptHeaderV1): boolean {
    return candidate.requestedAtMs < receipt.requestedAtMs
        || (candidate.requestedAtMs === receipt.requestedAtMs && candidate.id.localeCompare(receipt.id) < 0);
}

/**
 * Stop history paging/decryption as soon as both the active serving receipt and the first
 * rollback-eligible predecessor within retention are observed (exact match for
 * `projectDeploymentReceiptRetainedHistoryV1`).
 */
export function createDeploymentNoticeRollbackHistoryStop(
    environment: DeploymentEnvironmentDetailV1,
    receipt: DeploymentReceiptDetailV1,
    activeDeploymentId: string | undefined,
): Readonly<{
    needsHistory: boolean;
    skip(header: DeploymentReceiptHeaderV1): boolean;
    stopAfter(header: DeploymentReceiptHeaderV1): boolean;
    stopAfterDetail(detail: DeploymentReceiptDetailV1): boolean;
}> {
    const retainPrevious = environment.content.retainPreviousDeployments;
    const needsHistory = activeDeploymentId !== undefined && retainPrevious > 0;
    const makeTracker = () => {
        let seenActive = false;
        let seenPredecessor = false;
        let eligibleCount = 0;
        return {
            visit(header: DeploymentReceiptHeaderV1): Readonly<{ keep: boolean; done: boolean }> {
                let keep = false;
                if (header.id === activeDeploymentId) {
                    seenActive = true;
                    keep = true;
                } else if (!seenPredecessor && eligibleCount < retainPrevious && isDeploymentRollbackSourceEligibleV1(header.state)) {
                    eligibleCount += 1;
                    if (header.id !== receipt.deployment.id && isOlderThanReceipt(header, receipt.deployment)) {
                        seenPredecessor = true;
                        keep = true;
                    }
                }
                return { keep, done: seenActive && (seenPredecessor || eligibleCount >= retainPrevious) };
            },
            isDone: () => seenActive && (seenPredecessor || eligibleCount >= retainPrevious),
        };
    };
    const headerTracker = makeTracker();
    const detailTracker = makeTracker();
    return {
        needsHistory,
        skip: header => !headerTracker.visit(header).keep,
        stopAfter: () => headerTracker.isDone(),
        stopAfterDetail: detail => detailTracker.visit(detail.deployment).done,
    };
}

/** Share the finite history read with native health admission; no observer or timer is added. */
export async function readDeploymentNoticeHistory(
    receipts: AsyncIterable<DeploymentReceiptDetailV1> | undefined,
    stopAfter?: (receipt: DeploymentReceiptDetailV1) => boolean,
): Promise<DeploymentReceiptDetailV1[]> {
    const history: DeploymentReceiptDetailV1[] = [];
    try {
        if (receipts) {
            for await (const receipt of receipts) {
                history.push(receipt);
                if (stopAfter?.(receipt)) break;
            }
        }
        return history;
    } catch (error) {
        logger.warnLocalFile('[deploymentHealth] Retained history unavailable', {
            failureCause: projectActionFailureCauseV1(error, 'deployment.notice.history', { allowUnknownErrorCode: false }),
        });
        return [];
    }
}

/** The retained-history owner decides eligibility, including already-serving revisions. */
export function deploymentNoticeRollbackChoice(environment: DeploymentEnvironmentDetailV1,
    receipt: DeploymentReceiptDetailV1 | undefined, history: readonly DeploymentReceiptDetailV1[]): AccountNoticeRecoveryChoiceV1 | null {
    const link = environment.targetLinks.find(value => value.targetLink.id === environment.environment.runtimeTargetLinkId)?.targetLink;
    if (!receipt || !link) return null;
    const { retainedRollbackTarget: target } = projectDeploymentReceiptFactsV1(receipt, { receipt: receipt.deployment,
        items: history.map(row => ({ ...row.deployment, source: projectDeploymentReceiptSourceFactsV1(row.content).source })),
        complete: true, runtime: link, targetLinks: environment.targetLinks.map(value => value.targetLink),
        retainPreviousDeployments: environment.content.retainPreviousDeployments });
    if (!target) return null;
    return { actionId: DEPLOYMENT_ROLLBACK_ACTION_ID_V1, label: `Roll back to ${deploymentRevisionLabelV1(target.revision)}`,
        input: { serverId: environment.environment.serverId, environmentId: environment.environment.id,
            expectedRevision: environment.environment.revision, targetLinkId: link.id, expectedTargetLinkRevision: link.revision,
            requestKey: `notice-rollback:${receipt.deployment.id}`, deploymentId: target.deploymentId,
            contentArtifactId: environment.environment.contentArtifactId,
            contentHeaderVersion: environment.environment.contentHeaderVersion, contentBodyVersion: environment.environment.contentBodyVersion } };
}
