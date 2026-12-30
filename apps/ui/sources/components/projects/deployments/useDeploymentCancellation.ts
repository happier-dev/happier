import type { DeploymentReceiptPresentationV1 } from '@happier-dev/deployments/contracts/v1';
import { Modal } from '@/modal';
import { t } from '@/text';
import type { createDeploymentActions } from './deploymentActions';
import type { DeploymentReviewHandle } from './DeploymentEnvironmentDetail';
import { readHostedDeploymentTarget } from './deploymentPresentation';
import { useDeploymentPress } from './deploymentActionOutcome';

/** Receipt and removal recovery share the server's cancellation facts and the same Stop Action. */
export function useDeploymentCancellation(input: Readonly<{
    receipt: DeploymentReceiptPresentationV1 | null;
    environment?: Parameters<typeof readHostedDeploymentTarget>[0];
    cancel: ReturnType<typeof createDeploymentActions>['cancel'] | null;
    review: DeploymentReviewHandle;
    onOpenReceipt: (deploymentId: string) => void;
    onRequest?: () => void;
}>) {
    const press = useDeploymentPress(input.review, input.onOpenReceipt);
    const canCancel = input.cancel !== null && input.receipt?.cancellable === true;
    // A press answers for the deploy it was made on: a newer one shown in the same place can be canceled again.
    const deploymentId = input.receipt?.deployment.id;
    const pressedHere = deploymentId !== undefined && press.isLastPress(deploymentId);
    // The receipt records an accepted Cancel, so it stays requested here after a reload or a press on another surface.
    const cancelRequested = (pressedHere && (press.outcome?.kind === 'receipt' || press.outcome?.kind === 'started'))
        || input.receipt?.deployment.cancelRequestedAtMs !== undefined;
    const awaitingCancelConfirmation = (pressedHere && press.outcome?.kind === 'receipt'
        && press.outcome.cancellation === 'pending_controller')
        || (input.receipt?.deployment.cancelRequestedAtMs !== undefined
            && input.receipt.deployment.state === 'outcome_unknown' && input.receipt.deployment.settledAtMs === undefined);
    const cancelRefusal = pressedHere && press.outcome?.kind === 'refused' ? press.outcome : null;
    const requestCancel = () => {
        const { cancel, receipt } = input;
        if (!cancel || !receipt || !canCancel) return;
        input.onRequest?.();
        const hostedCredential = readHostedDeploymentTarget(input.environment ?? null, receipt.deployment.targetLinkId)?.hostedCredential;
        void press.press(() => cancel({ environmentId: receipt.deployment.environmentId,
            deploymentId: receipt.deployment.id, expectedReceiptRevision: receipt.deployment.revision,
            ...(hostedCredential ? { hostedCredential } : {}) }),
            { openReceipt: false, controlKey: receipt.deployment.id });
    };
    const pressCancel = () => {
        const consequence = input.receipt?.content ? input.receipt.cancellationConsequence : undefined;
        if (!consequence) { requestCancel(); return; }
        Modal.alert(t('projects.deployments.receipt.cancelAskTitle'),
            consequence.kind === 'service-down-until-rollback'
                ? t('projects.deployments.receipt.cancelStopped') : t('projects.deployments.receipt.cancelMayStop'), [
                { text: t('projects.deployments.receipt.cancelKeepGoing'), style: 'cancel' },
                { text: t('projects.deployments.receipt.cancelAnyway'), style: 'destructive', onPress: requestCancel },
            ]);
    };
    return { press, canCancel, cancelRequested, awaitingCancelConfirmation, cancelRefusal, pressCancel };
}
