import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isLiveDeploymentContentRowV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import {
    isDeploymentRollbackSourceEligibleV1,
    type DeploymentEnvironmentDetailV1,
    type DeploymentReceiptDetailV1,
    type DeploymentReceiptHeaderV1,
} from '@happier-dev/deployments/contracts/v1';
import { deploymentRevisionLabelV1, canOpenRecordedDeploymentBackupV1, projectOpenedDeploymentHistoryEntryV1, projectDeploymentReceiptFactsV1 } from '@happier-dev/deployments';
import { DEPLOYMENT_ROLLBACK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { INBOX_NOTICE_DISMISS_ACTION_ID_V1 } from '@happier-dev/protocol/actions/appShellActionIdsV1';
import type { AccountNoticeRecoveryChoiceV1 } from '@happier-dev/protocol/activity/accountNoticeRecoveryV1';
import { logger } from '@/ui/logger';

export function isOlderThanReceipt(candidate: DeploymentReceiptHeaderV1, receipt: DeploymentReceiptHeaderV1): boolean {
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
    isLatestReceipt(): boolean;
    skip(header: DeploymentReceiptHeaderV1): boolean;
    stopAfter(header: DeploymentReceiptHeaderV1): boolean;
    stopAfterDetail(detail: DeploymentReceiptDetailV1): boolean;
}> {
    const retainPrevious = environment.content?.retainPreviousDeployments ?? 0;
    // The recorded active release can be a recovery target even with no older releases retained.
    const needsHistory = activeDeploymentId !== undefined && (retainPrevious > 0
        || receipt.content.ownServer?.rollbackTarget?.deploymentId === activeDeploymentId);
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
    let latestDeploymentId: string | undefined;
    return {
        needsHistory,
        isLatestReceipt: () => latestDeploymentId === receipt.deployment.id,
        skip: header => {
            latestDeploymentId ??= header.id;
            return !headerTracker.visit(header).keep;
        },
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
    const { content } = environment;
    const link = environment.targetLinks.find(value => value.targetLink.id === environment.environment.runtimeTargetLinkId)?.targetLink;
    if (!receipt || !link || !content) return null;
    const { retainedRollbackTarget: target } = projectDeploymentReceiptFactsV1(receipt, { receipt: receipt.deployment,
        items: history.map(row => projectOpenedDeploymentHistoryEntryV1(row, content.name)),
        complete: true, runtime: link, targetLinks: environment.targetLinks.map(value => value.targetLink),
        retainPreviousDeployments: content.retainPreviousDeployments });
    if (!target) return null;
    const input = deploymentNoticeRollbackInput(environment.environment, link, target.deploymentId, receipt.deployment.id);
    return input && { actionId: DEPLOYMENT_ROLLBACK_ACTION_ID_V1, label: `Roll back to ${deploymentRevisionLabelV1(target.revision)}`, input };
}

function deploymentNoticeRollbackInput(
    owner: DeploymentEnvironmentDetailV1['environment'],
    link: DeploymentEnvironmentDetailV1['targetLinks'][number]['targetLink'],
    deploymentId: string,
    failedDeploymentId: string,
) {
    if (!isLiveDeploymentContentRowV1(owner) || !isLiveDeploymentContentRowV1(link)) return null;
    return { serverId: owner.serverId, environmentId: owner.id, expectedRevision: owner.revision,
        targetLinkId: link.id, expectedTargetLinkRevision: link.revision, deploymentId,
        contentArtifactId: owner.contentArtifactId, contentHeaderVersion: owner.contentHeaderVersion,
        contentBodyVersion: owner.contentBodyVersion, requestKey: `notice-rollback:${failedDeploymentId}` };
}

/** Project the failed rollout's recorded code and backup into the existing Inbox Actions. */
export function deploymentNoticeMigrationRecoveryChoices(environment: DeploymentEnvironmentDetailV1,
    link: DeploymentEnvironmentDetailV1['targetLinks'][number]['targetLink'], receipt: DeploymentReceiptDetailV1, artifactId: string):
    AccountNoticeRecoveryChoiceV1[] {
    const choices: AccountNoticeRecoveryChoiceV1[] = [];
    const target = receipt.content.ownServer?.rollbackTarget;
    const rollback = target && deploymentNoticeRollbackInput(environment.environment, link, target.deploymentId, receipt.deployment.id);
    if (rollback) {
        const copy = receipt.content.ownServer?.preMigrationBackup;
        const restoreBackupId = copy && canOpenRecordedDeploymentBackupV1(copy.configuration, environment.content?.backup)
            ? copy.source.snapshot.snapshotId : undefined;
        if (restoreBackupId) choices.push({ actionId: DEPLOYMENT_ROLLBACK_ACTION_ID_V1,
            label: 'Restore backup and roll back code',
            input: { ...rollback, restoreBackupId, requestKey: `notice-restore-rollback:${receipt.deployment.id}` } });
        choices.push({ actionId: DEPLOYMENT_ROLLBACK_ACTION_ID_V1, label: 'Roll back code only', input: rollback });
    }
    choices.push({ actionId: INBOX_NOTICE_DISMISS_ACTION_ID_V1, label: 'Keep and fix forward', input: { artifactId } });
    return choices;
}
