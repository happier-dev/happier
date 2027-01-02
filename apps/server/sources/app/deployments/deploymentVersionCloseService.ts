import { readHostedDeploymentVersionOccurrenceKind } from '@/app/automations/deploymentVersionCloseOccurrence';
import { CLOUD_AUTOMATION_LEASE_MS, settleCloudAutomationRun, type CloudAutomationClaim } from '@/app/automations/automationCloudClaimService';
import type { DeploymentVersionCountedResultV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { DeploymentVersionEvidenceChangedError, readAdmittedDeploymentVersionClose, prepareAdmittedDeploymentVersionCloseInTx,
    readAdmittedDeploymentVersionStep, prepareAdmittedDeploymentVersionStepInTx } from './deploymentVersionService';
import { createHostedAnalyticsService, type HostedVersionComparisonReader } from './hostedAnalyticsService';

type CloseClaim = Extract<CloudAutomationClaim, { jobKind: 'deployment_version_effect' }>;

type CloseExecution = Readonly<{ workerId: string; signal: AbortSignal }>;

export function createHostedDeploymentVersionCloser(env: NodeJS.ProcessEnv) {
    const { readAdmittedVersionComparison } = createHostedAnalyticsService(env);
    return (claim: CloseClaim, execution: CloseExecution) =>
        executeHostedDeploymentVersionClose(claim, execution, readAdmittedVersionComparison);
}

async function executeHostedDeploymentVersionClose(claim: CloseClaim,
    { workerId, signal }: CloseExecution, readComparison: HostedVersionComparisonReader): Promise<void> {
    const { runId, attempt, requesterAccountId, target } = claim;
    const { environmentId } = target;
    const settlement = { workerId, runId, attempt };
    if (signal.aborted) return;
    if (target.intent.kind === 'step') {
        const address = { ...target, requesterAccountId, intent: target.intent };
        const now = Date.now();
        const admitted = await readAdmittedDeploymentVersionStep(address, now);
        const reading = admitted && await readComparison(
            admitted.projectSourceId, environmentId, admitted.comparison, now, signal);
        if (signal.aborted) return;
        const result = reading?.kind === 'finished' ? reading.result : undefined;
        await settleCloudAutomationRun({ ...settlement, outcome: { kind: 'succeeded' }, deploymentVersionClose: {
            writesNotice: !!result?.limits.some(limit => limit.judgment === 'worse'),
            prepare: tx => admitted ? prepareAdmittedDeploymentVersionStepInTx(tx, address, admitted.steps, result, now) : Promise.resolve(null),
        } });
        return;
    }
    const address = { ...target, requesterAccountId, intent: target.intent };
    const admitted = await readAdmittedDeploymentVersionClose(address);
    if (!admitted) {
        await settleCloudAutomationRun({ ...settlement, outcome: { kind: 'succeeded' }, deploymentVersionClose: { writesNotice: false, prepare: async () => null } });
        return;
    }
    const { plan, projectSourceId } = admitted;
    const now = Date.now();
    const morning = readHostedDeploymentVersionOccurrenceKind(target, claim.triggerId, claim.causeScheduledFor) === 'morning';
    if (morning && now >= plan.comparison.evidenceEndsAt) {
        await settleCloudAutomationRun({ ...settlement, outcome: { kind: 'succeeded' }, deploymentVersionClose: { writesNotice: false, prepare: async () => null } });
        return;
    }
    const reading = await readComparison(projectSourceId, environmentId, plan.comparison, now, signal);
    if (signal.aborted) return;
    if (reading.kind === 'pending' || (reading.kind === 'unavailable' && reading.cause === 'analytics_store_unavailable')) {
        await settleCloudAutomationRun({
            ...settlement, outcome: { kind: 'retry', dueAt: Date.now() + CLOUD_AUTOMATION_LEASE_MS, errorCode: reading.cause },
        });
        return;
    }
    if (!morning && reading.kind === 'unavailable') {
        await settleCloudAutomationRun({
            ...settlement, outcome: { kind: 'failed', errorCode: reading.cause },
            deploymentVersionClose: {
                writesNotice: false,
                prepare: tx => prepareAdmittedDeploymentVersionCloseInTx(tx, address),
            },
        });
        return;
    }

    try {
        await settleCloudAutomationRun({
            ...settlement, outcome: reading.kind === 'unavailable'
                ? { kind: 'failed', errorCode: reading.cause } : { kind: 'succeeded' },
            deploymentVersionClose: {
                writesNotice: reading.kind === 'finished',
                prepare: tx => {
                    if (morning) return prepareAdmittedDeploymentVersionCloseInTx(tx, address, {
                        kind: 'morning', result: reading.kind === 'finished' ? reading.result : undefined,
                        admittedPlan: plan, nowMs: now,
                    });
                    if (reading.kind !== 'finished') return Promise.resolve(null);
                    const { result } = reading;
                    const choice: DeploymentVersionCountedResultV1['choice'] = plan.decision === 'manual' ? { kind: 'ask' }
                        : result.keepVersion === null ? { kind: 'record' }
                        : { kind: 'keep', versionId: result.keepVersion };
                    return prepareAdmittedDeploymentVersionCloseInTx(tx, address, {
                        kind: 'close', reading: { result, choice }, admittedPlan: plan, nowMs: now,
                    });
                },
            },
        });
    } catch (error) {
        if (!(error instanceof DeploymentVersionEvidenceChangedError)) throw error;
        await settleCloudAutomationRun({
            ...settlement, outcome: { kind: 'retry', dueAt: Date.now(), errorCode: 'deployment_version_evidence_changed' },
        });
    }
}
