import { CLOUD_AUTOMATION_LEASE_MS, settleCloudAutomationRun, type CloudAutomationClaim } from '@/app/automations/automationCloudClaimService';
import type { DeploymentVersionCountedResultV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { DeploymentVersionEvidenceChangedError, readAdmittedDeploymentVersionClose, prepareAdmittedDeploymentVersionCloseInTx } from './deploymentVersionService';
import { createHostedAnalyticsService } from './hostedAnalyticsService';

type CloseClaim = Extract<CloudAutomationClaim, { jobKind: 'deployment_version_effect' }>;

export async function executeHostedDeploymentVersionClose(claim: CloseClaim,
    { workerId, signal }: Readonly<{ workerId: string; signal: AbortSignal }>): Promise<void> {
    const { runId, attempt, requesterAccountId, target } = claim;
    const { environmentId } = target;
    const address = { ...target, requesterAccountId };
    const settlement = { workerId, runId, attempt };
    if (signal.aborted) return;
    const admitted = await readAdmittedDeploymentVersionClose(address);
    if (!admitted) {
        await settleCloudAutomationRun({ ...settlement, outcome: { kind: 'succeeded' }, deploymentVersionClose: { writesNotice: false, prepare: async () => null } });
        return;
    }
    const { plan, projectSourceId } = admitted;
    const now = Date.now();
    const analytics = createHostedAnalyticsService(process.env);
    const reading = await analytics.readAdmittedVersionComparison(projectSourceId, environmentId, plan.comparison, now, signal);
    if (signal.aborted) return;
    if (reading.kind === 'pending') {
        await settleCloudAutomationRun({
            ...settlement, outcome: { kind: 'retry', dueAt: Date.now() + CLOUD_AUTOMATION_LEASE_MS, errorCode: reading.cause },
        });
        return;
    }
    if (reading.kind === 'unavailable') {
        await settleCloudAutomationRun({
            ...settlement, outcome: { kind: 'failed', errorCode: reading.cause },
            deploymentVersionClose: {
                writesNotice: false,
                prepare: tx => prepareAdmittedDeploymentVersionCloseInTx(tx, address),
            },
        });
        return;
    }

    const { result } = reading;
    const choice: DeploymentVersionCountedResultV1['choice'] = plan.decision === 'manual' ? { kind: 'ask' }
        : result.keepVersion === null ? { kind: 'record' }
        : { kind: 'keep', versionId: result.keepVersion };
    try {
        await settleCloudAutomationRun({
            ...settlement, outcome: { kind: 'succeeded' },
            deploymentVersionClose: {
                writesNotice: choice.kind === 'ask',
                prepare: tx => prepareAdmittedDeploymentVersionCloseInTx(tx, address, {
                    reading: { result, choice }, admittedPlan: plan, nowMs: now,
                }),
            },
        });
    } catch (error) {
        if (!(error instanceof DeploymentVersionEvidenceChangedError)) throw error;
        await settleCloudAutomationRun({
            ...settlement, outcome: { kind: 'retry', dueAt: Date.now(), errorCode: 'deployment_version_evidence_changed' },
        });
    }
}
