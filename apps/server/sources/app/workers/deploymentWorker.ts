import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    DEPLOYMENT_BROKER_PRIVATE_OBSERVE_HTTP_PATH_V1, PrivateBrokerEffectResultV1Schema, isPrivateBrokerEffectPendingV1,
} from '@happier-dev/protocol/deployments/deploymentBrokerEffectV1';
import { claimHostedDeploymentInTx, isHostedDeploymentExecutionActiveInTx, recoverStaleHostedDeploymentInTx, settleHostedDeploymentInTx,
    acknowledgeHostedProviderInTx, claimHostedProviderObservationInTx, readHostedProviderPendingPage, type HostedDeploymentExecution } from '@/app/deployments/deploymentService';
import { deploymentWriteIsolationLevel } from '@/app/deployments/deploymentEnvironmentService';
import { submitPrivateBrokerOperation, submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';

import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { getActivePrismaRuntime } from '@/storage/prisma';
import { warn } from '@/utils/logging/log';

import { subscribeHomeWorkerWake } from './homeWorkerWake';
import { resolveEqualJitterRetryDelayMs } from './retryBackoff';

const queryScope = { transactionClass: 'hosted-deployment' };
const defaultStaleRunningAfterMs = 5 * 60_000;
const defaultExecutionTimeoutMs = 4 * 60_000;
/** Bounded stale-recovery page size so recovery wakes never scan every live running deployment. */
export const HOSTED_DEPLOYMENT_RECOVERY_BATCH_SIZE = 100;

async function readProviderCadence() {
    return (await import('@happier-dev/plugins-deploy-vercel/hosted')).vercelDeploymentStatusIntervalMs;
}

function hostedOperationScope() {
    return { acceptedControllerMachineId: null, acceptedHostedOperation: { not: getActivePrismaRuntime().DbNull } } as const;
}

async function runClaimedDeployment(job: HostedDeploymentExecution, signal: AbortSignal, executionTimeoutMs: number) {
    const deadline = AbortSignal.timeout(executionTimeoutMs);
    let outcome: Parameters<typeof settleHostedDeploymentInTx>[2];
    let state: Parameters<typeof settleHostedDeploymentInTx>[3];
    const proof = job.receipt.brokerEffect;
    if (!proof) {
        // A pre-cutover queue item cannot acquire broker-owned authority.
        outcome = { error: 'broker_operation_unavailable' };
        state = 'failed';
    } else {
        const run = await submitPrivateBrokerOperation(proof, PrivateBrokerEffectResultV1Schema, AbortSignal.any([signal, deadline]));
        if (run.ok) {
            if (isPrivateBrokerEffectPendingV1(run.result.state)) {
                if (run.result.providerDeploymentId) {
                    const pending = { providerDeploymentId: run.result.providerDeploymentId,
                        nextObservationAtMs: Date.now() + await readProviderCadence() };
                    await inTx(tx => acknowledgeHostedProviderInTx(tx, job, pending), {
                        ...queryScope, isolationLevel: deploymentWriteIsolationLevel(),
                    });
                    return;
                }
                outcome = { error: 'broker_operation_outcome_uncertain' };
                state = 'outcome_unknown';
            } else {
                outcome = { result: run.result };
                state = run.result.state;
            }
        } else {
            const code = run.errorCode ?? run.error;
            outcome = { error: code, ...(run.failureCause === undefined ? {} : { failureCause: run.failureCause }) };
            state = code === 'broker_operation_outcome_uncertain' || isActionOutcomeUnknownErrorCodeV1(code) ? 'outcome_unknown' : 'failed';
        }
    }
    await settleHostedDeployment(job, outcome, state);
}

async function settleHostedDeployment(job: HostedDeploymentExecution, outcome: Parameters<typeof settleHostedDeploymentInTx>[2],
    state: Parameters<typeof settleHostedDeploymentInTx>[3],
) {
    const environmentRemoved = await inTx(tx => settleHostedDeploymentInTx(tx, job, outcome, state), {
        ...queryScope, isolationLevel: deploymentWriteIsolationLevel(),
    });
    if (environmentRemoved) {
        const { finishHostedAnalyticsEnvironmentErasure } = await import('@/app/deployments/hostedAnalyticsService');
        if (!(await finishHostedAnalyticsEnvironmentErasure(job.environmentId, process.env))) {
            warn({ module: 'hostedAnalytics', environmentId: job.environmentId },
                'Environment analytics erasure remains pending after hosted teardown');
        }
    }
}

/** Drain reviewed receipts after a commit or reconnect. Idle queues have no timer. */
export function startDeploymentWorker(options: Readonly<{
    redisEnabled?: boolean;
    staleRunningAfterMs?: number;
    executionTimeoutMs?: number;
}> = {}) {
    const staleRunningAfterMs = options.staleRunningAfterMs ?? defaultStaleRunningAfterMs;
    const executionTimeoutMs = Math.min(options.executionTimeoutMs ?? defaultExecutionTimeoutMs, staleRunningAfterMs - 1);
    if (!Number.isSafeInteger(executionTimeoutMs) || executionTimeoutMs < 1) {
        throw new RangeError('Hosted deployment execution timeout must be a positive integer below the stale receipt threshold');
    }
    let stopped = false;
    let dirty = false;
    let active: Promise<void> | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let consecutiveFailures = 0;
    let executing: Readonly<{ job: HostedDeploymentExecution; controller: AbortController }> | null = null;
    const observationStop = new AbortController();

    async function consume() {
        let afterId: string | undefined;
        while (!stopped) {
            const queued = await db.deployment.findFirst({
                where: { state: 'queued', ...hostedOperationScope(),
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
                await runClaimedDeployment(job, controller.signal, executionTimeoutMs);
            } finally {
                executing = null;
            }
        }
    }

    async function observePendingProvider(): Promise<number> {
        let nextDeadline = Infinity;
        let afterId = '';
        while (!stopped) {
            const rows = await readHostedProviderPendingPage(afterId, HOSTED_DEPLOYMENT_RECOVERY_BATCH_SIZE);
            for (const row of rows) {
                if (stopped) return Infinity;
                afterId = row.id;
                const now = Date.now();
                const due = Number(row.due);
                if (due > now) {
                    nextDeadline = Math.min(nextDeadline, due);
                    continue;
                }
                const next = now + await readProviderCadence();
                try {
                    const claimed = await inTx(tx => claimHostedProviderObservationInTx(tx, {
                        deploymentId: row.id, environmentId: row.environmentId, dueAtOrBefore: now, nextObservationAtMs: next,
                    }), { ...queryScope, isolationLevel: deploymentWriteIsolationLevel() });
                    if (!claimed) {
                        nextDeadline = Math.min(nextDeadline, next);
                        continue;
                    }
                    const observed = await submitPrivateBrokerRequest(DEPLOYMENT_BROKER_PRIVATE_OBSERVE_HTTP_PATH_V1,
                        { effect: claimed.proof.request, providerDeploymentId: claimed.providerDeploymentId },
                        PrivateBrokerEffectResultV1Schema,
                        AbortSignal.any([observationStop.signal, AbortSignal.timeout(executionTimeoutMs)]));
                    if (stopped) return Infinity;
                    if (observed.ok) {
                        if (isPrivateBrokerEffectPendingV1(observed.result.state)) {
                            nextDeadline = Math.min(nextDeadline, next);
                            continue;
                        }
                        await settleHostedDeployment(claimed.execution, { result: observed.result }, observed.result.state);
                    } else {
                        const code = observed.errorCode ?? observed.error;
                        if (code === 'broker_operation_outcome_uncertain' || code === 'provider_request_failed') {
                            nextDeadline = Math.min(nextDeadline, next);
                            continue;
                        }
                        await settleHostedDeployment(claimed.execution, { error: code,
                            ...(observed.failureCause ? { failureCause: observed.failureCause } : {}) }, 'failed');
                    }
                } catch {
                    if (stopped) return Infinity;
                    warn({ module: 'deployment_worker', deploymentId: row.id }, 'Could not continue hosted provider deployment');
                    nextDeadline = Math.min(nextDeadline, next);
                }
            }
            if (rows.length < HOSTED_DEPLOYMENT_RECOVERY_BATCH_SIZE) break;
        }
        return nextDeadline;
    }

    async function recoverRunning() {
        // Read after draining so a receipt claimed by another worker during the
        // queue scan still gets a recovery deadline if that worker disappears.
        const now = Date.now();
        const startedAtOrBefore = new Date(now - staleRunningAfterMs);
        let cursor: Readonly<{ startedAt: Date; id: string }> | undefined;
        while (!stopped) {
            const stale = await db.deployment.findMany({
                where: {
                    state: 'running',
                    ...hostedOperationScope(),
                    startedAt: { lte: startedAtOrBefore },
                    ...(cursor
                        ? {
                            OR: [
                                { startedAt: { gt: cursor.startedAt } },
                                { startedAt: cursor.startedAt, id: { gt: cursor.id } },
                            ],
                        }
                        : {}),
                },
                orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
                take: HOSTED_DEPLOYMENT_RECOVERY_BATCH_SIZE,
                select: { id: true, environmentId: true, startedAt: true },
            });
            for (const row of stale) {
                if (stopped) return Infinity;
                await inTx(tx => recoverStaleHostedDeploymentInTx(tx, {
                    deploymentId: row.id, environmentId: row.environmentId, startedAtOrBefore,
                }), { ...queryScope, isolationLevel: deploymentWriteIsolationLevel() });
            }
            if (stale.length < HOSTED_DEPLOYMENT_RECOVERY_BATCH_SIZE) break;
            const last = stale[stale.length - 1]!;
            if (!last.startedAt) break;
            cursor = { startedAt: last.startedAt, id: last.id };
        }
        if (stopped) return Infinity;
        const nextRunning = await db.deployment.findFirst({
            where: {
                state: 'running',
                ...hostedOperationScope(),
                startedAt: { gt: startedAtOrBefore },
            },
            orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
            select: { startedAt: true },
        });
        return nextRunning?.startedAt ? nextRunning.startedAt.getTime() + staleRunningAfterMs : Infinity;
    }

    function scheduleWake(delayMs: number) {
        if (stopped) return;
        timer = setTimeout(() => {
            timer = undefined;
            wake();
        }, delayMs);
        timer.unref();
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
        if (active || (timer && consecutiveFailures > 0)) return;
        clearTimeout(timer);
        timer = undefined;
        active = Promise.resolve().then(async () => {
            let nextDeadline = Infinity;
            while (dirty && !stopped) {
                dirty = false;
                await consume();
                if (!stopped) nextDeadline = Math.min(await observePendingProvider(), await recoverRunning());
            }
            consecutiveFailures = 0;
            if (Number.isFinite(nextDeadline)) scheduleWake(Math.max(0, nextDeadline - Date.now()));
        }).catch(() => {
            if (stopped) return;
            warn({ module: 'deployment_worker' }, 'Could not process hosted deployment receipt');
            scheduleWake(resolveEqualJitterRetryDelayMs({ attempt: ++consecutiveFailures, baseCapMs: 5_000, maxCapMs: 60_000 }));
        }).finally(() => {
            active = null;
            if (dirty && !timer) wake();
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
            clearTimeout(timer);
            unsubscribe();
            executing?.controller.abort();
            observationStop.abort();
            await active;
        },
    };
}
