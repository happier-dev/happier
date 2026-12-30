import { deploymentSettledReceiptStateV1, type DeploymentReceiptHeaderV1 } from '@happier-dev/plugin-sdk/protocol';
import {
    DEPLOYMENT_RECEIPT_HEADLINE_COPY_EN, DEPLOYMENT_RECEIPT_STATE_COPY_EN, OPERATION_HEADLINES, UNVERSIONED_TEARDOWN_HEADLINES,
    type HeadlineKey, type ReceiptOperation, type SettledState, type TitleParams,
} from './receiptTitle.js';

type TitledReceipt = Pick<DeploymentReceiptHeaderV1, 'state' | 'operation'>
    & Partial<Pick<DeploymentReceiptHeaderV1, 'rollbackOfDeploymentId' | 'predecessorDeploymentId' | 'restoreBackupId'>>;

/** A same-release retry reads as a deploy unless it restored data from a backup. */
function readTitledOperation(receipt: TitledReceipt): ReceiptOperation {
    return receipt.operation === 'rollback' && receipt.restoreBackupId === undefined && receipt.rollbackOfDeploymentId !== undefined
        && receipt.rollbackOfDeploymentId === receipt.predecessorDeploymentId ? 'deploy' : receipt.operation;
}

/** The same title for Receipt pages, History rows and evidence. Hosts can supply their locale. */
export function deploymentReceiptTitleV1(
    receipt: TitledReceipt,
    revisionLabel: string | null,
    copy: {
        headline(key: HeadlineKey, params: TitleParams): string;
        state(state: SettledState): string;
    } = {
        headline: (key, params) => DEPLOYMENT_RECEIPT_HEADLINE_COPY_EN[key](params),
        state: (state) => DEPLOYMENT_RECEIPT_STATE_COPY_EN[state],
    },
): string {
    const state = deploymentSettledReceiptStateV1(receipt.state);
    if (state === 'skipped') return copy.headline('projects.deployments.headlineSkipped', { sha: revisionLabel ?? '' });
    if (revisionLabel === null) {
        return receipt.operation === 'teardown' && state !== 'queued' && state !== 'outcome_unknown'
            ? copy.headline(UNVERSIONED_TEARDOWN_HEADLINES[state], { sha: '' }) : copy.state(state);
    }
    if (state === 'queued') return copy.headline('projects.deployments.headlineQueued', { sha: revisionLabel });
    if (state === 'outcome_unknown') return copy.headline('projects.deployments.headlineUnknown', { sha: revisionLabel });
    return copy.headline(OPERATION_HEADLINES[readTitledOperation(receipt)][state], { sha: revisionLabel });
}
