import { DeploymentTargetRoleResultV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { claimHostedDeploymentInTx, isHostedDeploymentExecutionActiveInTx, settleHostedDeploymentInTx,
    type HostedDeploymentExecution } from '@/app/deployments/deploymentService';
import { deploymentWriteIsolationLevel } from '@/app/deployments/deploymentEnvironmentService';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { getActivePrismaRuntime } from '@/storage/prisma';
import { warn } from '@/utils/logging/log';

import { runHostedApiDeployment } from './hostedWorkerExecution';
import { subscribeHomeWorkerWake } from './homeWorkerWake';

const queryScope = { transactionClass: 'hosted-deployment' };

async function runClaimedDeployment(job: HostedDeploymentExecution, signal: AbortSignal, fetchProvider?: typeof fetch) {
    let outcome: Parameters<typeof settleHostedDeploymentInTx>[2];
    let state: Parameters<typeof settleHostedDeploymentInTx>[3];
    try {
        const run = await runHostedApiDeployment(job, signal, fetchProvider);
        if (!run.ok) {
            outcome = { error: run.error };
            state = 'failed';
        } else {
            const result = DeploymentTargetRoleResultV1Schema.parse(run.value);
            outcome = { result };
            state = result.state === 'queued' || result.state === 'running' ? 'running_unverified' : result.state;
        }
    } catch (error) {
        outcome = { error: signal.aborted ? 'cancelled' : error instanceof PluginError ? error.code : 'provider_outcome_unknown' };
        state = 'outcome_unknown';
    }
    await inTx(tx => settleHostedDeploymentInTx(tx, job, outcome, state), {
        ...queryScope, isolationLevel: deploymentWriteIsolationLevel(),
    });
}

/** Drain reviewed receipts after a commit or reconnect. Idle queues have no timer. */
export function startDeploymentWorker(options: Readonly<{
    redisEnabled?: boolean;
    fetchProvider?: typeof fetch;
}> = {}) {
    let stopped = false;
    let dirty = false;
    let active: Promise<void> | null = null;
    let executing: Readonly<{ job: HostedDeploymentExecution; controller: AbortController }> | null = null;

    async function consume() {
        let afterId: string | undefined;
        while (!stopped) {
            const queued = await db.deployment.findFirst({
                where: { state: 'queued', acceptedControllerMachineId: null, acceptedHostedOperation: { not: getActivePrismaRuntime().DbNull },
                    ...(afterId ? { id: { gt: afterId } } : {}) },
                orderBy: { id: 'asc' }, select: { id: true, environmentId: true },
            });
            if (!queued || stopped) return;
            afterId = queued.id;
            const job = await inTx(tx => claimHostedDeploymentInTx(tx, {
                deploymentId: queued.id, environmentId: queued.environmentId,
            }), { ...queryScope, isolationLevel: deploymentWriteIsolationLevel() });
            if (!job) continue;
            const controller = new AbortController();
            executing = { job, controller };
            if (stopped) controller.abort();
            try {
                await runClaimedDeployment(job, controller.signal, options.fetchProvider);
            } finally {
                executing = null;
            }
        }
    }

    function wake(): void {
        if (stopped) return;
        dirty = true;
        if (executing) {
            const { job, controller } = executing;
            void inReadSnapshot(tx => isHostedDeploymentExecutionActiveInTx(tx, job), {
                ...queryScope, singleStatementRead: true,
            }).then(allowed => { if (!allowed) controller.abort(); }, () => {});
        }
        if (active) return;
        active = Promise.resolve().then(async () => {
            while (dirty && !stopped) {
                dirty = false;
                await consume();
            }
        }).catch(() => warn({ module: 'deployment_worker' }, 'Could not process hosted deployment receipt')).finally(() => {
            active = null;
            if (dirty) wake();
        });
    }

    const unsubscribe = subscribeHomeWorkerWake('deployment', wake, options.redisEnabled ?? false);
    wake();
    return {
        async settled() {
            while (active) await active;
        },
        async stop() {
            stopped = true;
            unsubscribe();
            executing?.controller.abort();
            await active;
        },
    };
}
