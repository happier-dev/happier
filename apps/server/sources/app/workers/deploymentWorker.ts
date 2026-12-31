import { BROKER_JOBS_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { classifyAcceptedDeploymentObservationFailureV1 } from '@happier-dev/deployments/platform';
import { isActionOutcomeUnknownErrorCodeV1, projectActionFailureCauseV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { isPrivateBrokerCredentialResourceId } from '@happier-dev/protocol/deployments/deploymentIdentifiersV1';
import { DeploymentTargetRoleResultV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import {
    DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1, DEPLOYMENT_BROKER_PRIVATE_OBSERVE_HTTP_PATH_V1,
    DEPLOYMENT_BROKER_PRIVATE_CANCEL_HTTP_PATH_V1, PrivateBrokerEffectResultV1Schema, isPrivateBrokerEffectPendingV1,
} from '@happier-dev/protocol/deployments/deploymentBrokerEffectV1';
import { VERCEL_DEPLOYMENT_PLUGIN_ID_V1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';
import { claimHostedDeploymentInTx, isHostedDeploymentExecutionActiveInTx, recoverStaleHostedDeploymentInTx, settleHostedDeploymentInTx,
    acknowledgeHostedProviderInTx, claimHostedProviderObservationInTx, deferHostedProviderObservationInTx, readHostedProviderPendingPage,
    readNextHostedProviderObservationAt, readHostedRecoveryCandidates, readNextHostedRecoveryStartAfter, type HostedDeploymentExecution } from '@/app/deployments/deploymentService';
import { brokerDeploymentEffectResultV1 } from '@/app/deployments/hostedDeploymentOperationContract';
import { deploymentWriteIsolationLevel } from '@/app/deployments/deploymentEnvironmentService';
import { readDeploymentCredentialCustody, submitPrivateBrokerOperation, submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';

import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { getActivePrismaRuntime } from '@/storage/prisma';
import { warn } from '@/utils/logging/log';

import { parseHostedDeploymentWakeHint } from './deploymentWakeHint';
import { subscribeHomeWorkerWake } from './homeWorkerWake';
import { isPlatformDeploymentTargetKey, readPlatformTargetStatusIntervalMs, type PlatformDeploymentTargetKey } from './platformTargetRole';
import { resolveEqualJitterRetryDelayMs } from './retryBackoff';

const queryScope = { transactionClass: 'hosted-deployment' };
const defaultStaleRunningAfterMs = 5 * 60_000;
const defaultExecutionTimeoutMs = 4 * 60_000;
/** Bounded stale-recovery page size so recovery wakes never scan every live running deployment. */
export const HOSTED_DEPLOYMENT_RECOVERY_BATCH_SIZE = 100;
/**
 * Bounded concurrent outbound private-broker submissions per worker process,
 * matching the default outbound network worker budget (8) so one slow
 * Environment cannot head-of-line block independent Environments.
 */
export const HOSTED_DEPLOYMENT_DEFAULT_CONCURRENCY = 8;

const defaultProviderTarget: PlatformDeploymentTargetKey = `${VERCEL_DEPLOYMENT_PLUGIN_ID_V1}/vercel`;

async function acknowledgePendingHostedProvider(job: HostedDeploymentExecution, providerDeploymentId: string) {
    const nextObservationAtMs = Date.now() + await readPlatformTargetStatusIntervalMs(job.receipt.target, 0);
    await inTx(tx => acknowledgeHostedProviderInTx(tx, job, { providerDeploymentId, nextObservationAtMs }), {
        ...queryScope, isolationLevel: deploymentWriteIsolationLevel(),
    });
}

function hostedOperationScope() {
    return { acceptedControllerMachineId: null, acceptedHostedOperation: { not: getActivePrismaRuntime().DbNull } } as const;
}

type HostedDeploymentFailureSettlement = Readonly<{
    outcome: Parameters<typeof settleHostedDeploymentInTx>[2];
    state: 'failed' | 'outcome_unknown';
}>;

/** Classify a deployment execution refusal once for both Broker and non-Broker paths. */
function classifyHostedDeploymentFailure(input: Readonly<{
    code: string;
    failureCause?: ActionFailureCauseV1;
    effectAttempted?: boolean;
}>): HostedDeploymentFailureSettlement {
    const outcome = {
        error: input.code,
        ...(input.failureCause === undefined ? {} : { failureCause: input.failureCause }),
    };
    const uncertain = input.effectAttempted === true
        || input.code === 'broker_operation_outcome_uncertain'
        || input.code === 'provider_outcome_unknown'
        || input.code === 'cancelled'
        || isActionOutcomeUnknownErrorCodeV1(input.code);
    return { outcome, state: uncertain ? 'outcome_unknown' : 'failed' };
}

async function runClaimedDeployment(job: HostedDeploymentExecution, signal: AbortSignal, executionTimeoutMs: number) {
    const deadline = AbortSignal.timeout(executionTimeoutMs);
    let outcome: Parameters<typeof settleHostedDeploymentInTx>[2];
    let state: Parameters<typeof settleHostedDeploymentInTx>[3];
    const proof = job.receipt.brokerEffect;
    const { brokerPush } = job.receipt;
    const brokerAuthority = job.receipt.brokerJob ?? proof ?? brokerPush;
    if (!brokerAuthority && (readDeploymentCredentialCustody() === 'broker'
        || isPrivateBrokerCredentialResourceId(job.receipt.credential.resourceId))) {
        outcome = { error: 'broker_operation_unavailable' };
        state = 'failed';
    } else if (!brokerAuthority) {
        try {
            const { runHostedApiDeployment } = await import('./hostedWorkerExecution');
            const run = await runHostedApiDeployment(job, AbortSignal.any([signal, deadline]));
            deadline.throwIfAborted();
            if (run.ok) {
                const result = DeploymentTargetRoleResultV1Schema.parse(run.value);
                if (isPrivateBrokerEffectPendingV1(result.state)) {
                    if (result.providerDeploymentId) {
                        await acknowledgePendingHostedProvider(job, result.providerDeploymentId);
                        return;
                    }
                    outcome = { error: 'provider_outcome_unknown' };
                    state = 'outcome_unknown';
                } else {
                    outcome = { result };
                    state = result.state;
                }
            } else {
                ({ outcome, state } = classifyHostedDeploymentFailure({ code: run.error }));
            }
        } catch (error) {
            ({ outcome, state } = deadline.aborted
                ? classifyHostedDeploymentFailure({ code: 'provider_outcome_unknown' })
                : signal.aborted
                    ? classifyHostedDeploymentFailure({ code: 'cancelled' })
                    : isPluginError(error)
                        ? classifyHostedDeploymentFailure({
                            code: error.code,
                            failureCause: projectActionFailureCauseV1(error, 'deployment.hosted.execute'),
                            effectAttempted: error.data.effectAttempted,
                        })
                        : classifyHostedDeploymentFailure({ code: 'provider_outcome_unknown' }));
        }
    } else {
        const effectSignal = AbortSignal.any([signal, deadline]);
        const run = brokerPush
            ? await submitPrivateBrokerRequest(BROKER_JOBS_PATH_V1, { kind: 'deployment.push', operationId: brokerPush.operationId },
                brokerDeploymentEffectResultV1, effectSignal)
            : 'press' in brokerAuthority
            ? await submitPrivateBrokerRequest(BROKER_JOBS_PATH_V1, brokerAuthority, brokerDeploymentEffectResultV1, effectSignal)
            : 'request' in brokerAuthority
                ? await submitPrivateBrokerOperation(brokerAuthority, PrivateBrokerEffectResultV1Schema, effectSignal)
                : await submitPrivateBrokerRequest(DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1, brokerAuthority, PrivateBrokerEffectResultV1Schema, effectSignal);
        if (run.ok) {
            if (isPrivateBrokerEffectPendingV1(run.result.state)) {
                if (run.result.providerDeploymentId) {
                    await acknowledgePendingHostedProvider(job, run.result.providerDeploymentId);
                    return;
                }
                outcome = { error: 'broker_operation_outcome_uncertain' };
                state = 'outcome_unknown';
            } else {
                outcome = { result: run.result };
                state = run.result.state;
            }
        } else {
            ({ outcome, state } = classifyHostedDeploymentFailure({
                code: run.errorCode ?? run.error,
                failureCause: run.failureCause,
                effectAttempted: run.effectAttempted,
            }));
        }
    }
    await settleHostedDeployment(job, outcome, state);
}

type ClaimedHostedObservation = NonNullable<Awaited<ReturnType<typeof claimHostedProviderObservationInTx>>>;

async function settleOrDeferHostedObservationFailure(
    claimed: ClaimedHostedObservation,
    next: number,
    input: Readonly<{
        code: string;
        failureCause?: ActionFailureCauseV1;
        retryable?: boolean;
        details?: unknown;
    }>,
): Promise<'pending-at-existing-deadline' | void> {
    const disposition = classifyAcceptedDeploymentObservationFailureV1({
        code: input.code,
        httpStatus: input.failureCause?.httpStatus,
        retryable: input.retryable,
        details: input.details,
    });
    if (disposition.kind === 'retry') {
        const due = disposition.retryAtMs !== undefined ? Math.max(next, disposition.retryAtMs) : next;
        if (due > next) {
            await inTx(tx => deferHostedProviderObservationInTx(tx, claimed.execution, next, due), {
                ...queryScope, isolationLevel: deploymentWriteIsolationLevel(),
            });
            return;
        }
        return 'pending-at-existing-deadline';
    }
    await settleHostedDeployment(
        claimed.execution,
        { error: input.code, ...(input.failureCause ? { failureCause: input.failureCause } : {}) },
        disposition.state,
    );
}

async function runClaimedObservation(
    claimed: ClaimedHostedObservation,
    next: number,
    signal: AbortSignal,
    executionTimeoutMs: number,
): Promise<'pending-at-existing-deadline' | void> {
    const observeSignal = AbortSignal.any([signal, AbortSignal.timeout(executionTimeoutMs)]);
    const { brokerJob: generalJob, brokerCancelJob, brokerPush } = claimed.execution.receipt;
    const cancelJob = claimed.cancel ? brokerCancelJob : undefined;
    if (generalJob || claimed.brokerRequest || brokerPush) {
        const path = claimed.cancel
            ? DEPLOYMENT_BROKER_PRIVATE_CANCEL_HTTP_PATH_V1
            : DEPLOYMENT_BROKER_PRIVATE_OBSERVE_HTTP_PATH_V1;
        const observed = brokerPush
            ? await submitPrivateBrokerRequest(BROKER_JOBS_PATH_V1, {
                kind: 'deployment.push', operationId: brokerPush.operationId,
                ...(claimed.cancel ? { cancel: true } : { observe: true }),
            }, brokerDeploymentEffectResultV1, observeSignal)
            : cancelJob
            ? await submitPrivateBrokerRequest(BROKER_JOBS_PATH_V1, { job: cancelJob, original: generalJob }, brokerDeploymentEffectResultV1, observeSignal)
            : generalJob ? await submitPrivateBrokerRequest(BROKER_JOBS_PATH_V1, generalJob, brokerDeploymentEffectResultV1, observeSignal,
                process.env, new URLSearchParams({ observe: '1' }))
            : await submitPrivateBrokerRequest(path,
                { effect: claimed.brokerRequest, providerDeploymentId: claimed.providerDeploymentId },
                PrivateBrokerEffectResultV1Schema, observeSignal);
        if (signal.aborted) return;
        if (observed.ok) {
            if (isPrivateBrokerEffectPendingV1(observed.result.state)) return 'pending-at-existing-deadline';
            await settleHostedDeployment(claimed.execution, { result: observed.result }, observed.result.state);
        } else {
            const retryable = observed.details !== null
                && typeof observed.details === 'object'
                && !Array.isArray(observed.details)
                && 'retryable' in observed.details
                && typeof observed.details.retryable === 'boolean'
                ? observed.details.retryable
                : undefined;
            return await settleOrDeferHostedObservationFailure(claimed, next, {
                code: observed.errorCode ?? observed.error,
                failureCause: observed.failureCause,
                retryable,
                details: observed.details,
            });
        }
        return;
    }
    try {
        const { cancelHostedApiDeployment, observeHostedApiDeployment } = await import('./hostedWorkerExecution');
        const observed = claimed.cancel
            ? await cancelHostedApiDeployment(claimed.execution, claimed.providerDeploymentId, observeSignal)
            : await observeHostedApiDeployment(claimed.execution, claimed.providerDeploymentId, observeSignal);
        if (signal.aborted) return;
        if (observed.ok) {
            const result = DeploymentTargetRoleResultV1Schema.parse(observed.value);
            if (isPrivateBrokerEffectPendingV1(result.state)) return 'pending-at-existing-deadline';
            await settleHostedDeployment(claimed.execution, { result }, result.state);
        } else {
            return await settleOrDeferHostedObservationFailure(claimed, next, { code: observed.error });
        }
    } catch (error) {
        if (signal.aborted) return;
        if (isPluginError(error)) {
            const failureCause = projectActionFailureCauseV1(error, 'deployment.hosted.observe');
            return await settleOrDeferHostedObservationFailure(claimed, next, {
                code: error.code,
                failureCause,
                retryable: error.retryable,
                details: error.data.details,
            });
        }
        throw error;
    }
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
    concurrency?: number;
}> = {}) {
    const staleRunningAfterMs = options.staleRunningAfterMs ?? defaultStaleRunningAfterMs;
    const executionTimeoutMs = Math.min(options.executionTimeoutMs ?? defaultExecutionTimeoutMs, staleRunningAfterMs - 1);
    if (!Number.isSafeInteger(executionTimeoutMs) || executionTimeoutMs < 1) {
        throw new RangeError('Hosted deployment execution timeout must be a positive integer below the stale receipt threshold');
    }
    const concurrency = options.concurrency ?? HOSTED_DEPLOYMENT_DEFAULT_CONCURRENCY;
    if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
        throw new RangeError('Hosted deployment worker concurrency must be a positive integer');
    }

    type ActiveExecution = {
        readonly job: HostedDeploymentExecution;
        readonly controller: AbortController;
        promise: Promise<void>;
        activeCheckScheduled: boolean;
        activeCheckInFlight: boolean;
        activeCheckPending: boolean;
        drainWhenSettled: boolean;
    };

    let stopped = false;
    let dirty = false;
    let active: Promise<void> | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let consecutiveFailures = 0;
    const inFlightByDeploymentId = new Map<string, ActiveExecution>();
    const inFlightByEnvironmentId = new Map<string, ActiveExecution>();

    function runActiveCheck(entry: ActiveExecution): void {
        entry.activeCheckInFlight = true;
        entry.activeCheckPending = false;
        void inReadSnapshot(tx => isHostedDeploymentExecutionActiveInTx(tx, entry.job), {
            ...queryScope, singleStatementRead: true,
        }).then(allowed => {
            if (!allowed) entry.controller.abort();
        }, () => {}).finally(() => {
            entry.activeCheckInFlight = false;
            if (entry.activeCheckPending && !stopped && !entry.controller.signal.aborted
                && inFlightByDeploymentId.get(entry.job.deploymentId) === entry) {
                runActiveCheck(entry);
            }
        });
    }

    function requestActiveCheck(entry: ActiveExecution): void {
        if (stopped || entry.controller.signal.aborted) return;
        if (entry.activeCheckInFlight) {
            entry.activeCheckPending = true;
            return;
        }
        if (entry.activeCheckScheduled) return;
        entry.activeCheckScheduled = true;
        queueMicrotask(() => {
            entry.activeCheckScheduled = false;
            if (stopped || entry.controller.signal.aborted || inFlightByDeploymentId.get(entry.job.deploymentId) !== entry) return;
            runActiveCheck(entry);
        });
    }

    function startInFlight(
        job: HostedDeploymentExecution,
        run: (signal: AbortSignal) => Promise<'pending-at-existing-deadline' | void>,
        onError: () => void,
    ): void {
        const controller = new AbortController();
        if (stopped) controller.abort();
        const entry: ActiveExecution = {
            job,
            controller,
            promise: Promise.resolve(),
            activeCheckScheduled: false,
            activeCheckInFlight: false,
            activeCheckPending: false,
            drainWhenSettled: false,
        };
        inFlightByDeploymentId.set(job.deploymentId, entry);
        inFlightByEnvironmentId.set(job.environmentId, entry);
        let pendingAtExistingDeadline = false;
        entry.promise = run(controller.signal).then(result => {
            pendingAtExistingDeadline = result === 'pending-at-existing-deadline';
        }).catch(() => {
            if (stopped) return;
            onError();
        }).finally(() => {
            const wasAtCapacity = inFlightByDeploymentId.size >= concurrency;
            if (inFlightByDeploymentId.get(job.deploymentId) === entry) {
                inFlightByDeploymentId.delete(job.deploymentId);
            }
            inFlightByEnvironmentId.delete(job.environmentId);
            if (!stopped && (!pendingAtExistingDeadline || wasAtCapacity || entry.drainWhenSettled)) wakeDrain(false);
        });
    }

    function startExecution(job: HostedDeploymentExecution): void {
        startInFlight(
            job,
            signal => runClaimedDeployment(job, signal, executionTimeoutMs),
            () => warn({ module: 'deployment_worker' }, 'Could not process hosted deployment receipt'),
        );
    }

    async function consume() {
        const skippedDeploymentIds: string[] = [];
        while (!stopped && inFlightByDeploymentId.size < concurrency) {
            const slots = concurrency - inFlightByDeploymentId.size;
            const excludedEnvironments = inFlightByEnvironmentId.size > 0 ? [...inFlightByEnvironmentId.keys()] : undefined;
            const candidates = await db.deployment.findMany({
                where: {
                    state: 'queued',
                    ...hostedOperationScope(),
                    ...(excludedEnvironments ? { environmentId: { notIn: excludedEnvironments } } : {}),
                    ...(skippedDeploymentIds.length > 0 ? { id: { notIn: skippedDeploymentIds } } : {}),
                },
                orderBy: { id: 'asc' },
                distinct: ['environmentId'],
                take: slots,
                select: { id: true, environmentId: true },
            });
            if (candidates.length === 0 || stopped) return;
            let missed = false;
            for (const queued of candidates) {
                if (stopped) return;
                if (inFlightByDeploymentId.size >= concurrency) break;
                if (inFlightByEnvironmentId.has(queued.environmentId)) {
                    missed = true;
                    continue;
                }
                const job = await inTx(tx => claimHostedDeploymentInTx(tx, {
                    deploymentId: queued.id, environmentId: queued.environmentId,
                }), { ...queryScope, isolationLevel: deploymentWriteIsolationLevel() });
                if (!job) {
                    skippedDeploymentIds.push(queued.id);
                    missed = true;
                    continue;
                }
                startExecution(job);
            }
            if (candidates.length < slots && !missed) return;
        }
    }

    async function observePendingProvider(): Promise<number> {
        const dueAtOrBefore = Date.now();
        let nextDeadline = Infinity;
        let afterId = '';
        while (!stopped && inFlightByDeploymentId.size < concurrency) {
            const rows = await readHostedProviderPendingPage(afterId, HOSTED_DEPLOYMENT_RECOVERY_BATCH_SIZE, dueAtOrBefore);
            for (const row of rows) {
                if (stopped) return Infinity;
                if (inFlightByDeploymentId.size >= concurrency) break;
                afterId = row.id;
                const entry = inFlightByEnvironmentId.get(row.environmentId);
                if (entry) {
                    entry.drainWhenSettled = true;
                    continue;
                }
                const now = Date.now();
                const target = isPlatformDeploymentTargetKey(row.target) ? row.target : defaultProviderTarget;
                const elapsedMs = now - (row.startedAt?.getTime() ?? now);
                const next = now + await readPlatformTargetStatusIntervalMs(target, elapsedMs);
                try {
                    const claimed = await inTx(tx => claimHostedProviderObservationInTx(tx, {
                        deploymentId: row.id, environmentId: row.environmentId, dueAtOrBefore: now, nextObservationAtMs: next,
                    }), { ...queryScope, isolationLevel: deploymentWriteIsolationLevel() });
                    if (!claimed) {
                        nextDeadline = Math.min(nextDeadline, next);
                        continue;
                    }
                    startInFlight(
                        claimed.execution,
                        signal => runClaimedObservation(claimed, next, signal, executionTimeoutMs),
                        () => warn({ module: 'deployment_worker', deploymentId: row.id }, 'Could not continue hosted provider deployment'),
                    );
                    nextDeadline = Math.min(nextDeadline, next);
                } catch {
                    if (stopped) return Infinity;
                    warn({ module: 'deployment_worker', deploymentId: row.id }, 'Could not continue hosted provider deployment');
                    nextDeadline = Math.min(nextDeadline, next);
                }
            }
            if (rows.length < HOSTED_DEPLOYMENT_RECOVERY_BATCH_SIZE) break;
        }
        if (stopped) return Infinity;
        return Math.min(nextDeadline, await readNextHostedProviderObservationAt(dueAtOrBefore));
    }

    async function recoverRunning() {
        // Read after draining so a receipt claimed by another worker during the
        // queue scan still gets a recovery deadline if that worker disappears.
        const now = Date.now();
        const startedAtOrBefore = new Date(now - staleRunningAfterMs);
        let cursor: Readonly<{ startedAt: Date; id: string }> | undefined;
        while (!stopped) {
            const stale = await readHostedRecoveryCandidates(startedAtOrBefore, HOSTED_DEPLOYMENT_RECOVERY_BATCH_SIZE, cursor);
            for (const row of stale) {
                if (stopped) return Infinity;
                await inTx(tx => recoverStaleHostedDeploymentInTx(tx, {
                    deploymentId: row.id, environmentId: row.environmentId, startedAtOrBefore,
                }), { ...queryScope, isolationLevel: deploymentWriteIsolationLevel() });
            }
            if (stale.length < HOSTED_DEPLOYMENT_RECOVERY_BATCH_SIZE) break;
            const last = stale[stale.length - 1]!;
            cursor = { startedAt: last.startedAt, id: last.id };
        }
        if (stopped) return Infinity;
        const nextStartedAt = await readNextHostedRecoveryStartAfter(startedAtOrBefore);
        return nextStartedAt ? nextStartedAt.getTime() + staleRunningAfterMs : Infinity;
    }

    function clearDrainTimer(): void {
        if (!timer) return;
        clearTimeout(timer);
        timer = undefined;
    }

    function armDrainTimer(delayMs: number): void {
        clearDrainTimer();
        if (stopped) return;
        const handle = setTimeout(() => {
            if (timer !== handle || stopped) return;
            timer = undefined;
            wake();
        }, delayMs);
        handle.unref();
        timer = handle;
    }

    function wakeDrain(allowAtCapacity: boolean): void {
        if (stopped) return;
        dirty = true;
        if (!allowAtCapacity && inFlightByDeploymentId.size >= concurrency) return;
        if (active || (timer && consecutiveFailures > 0)) return;
        clearDrainTimer();
        active = Promise.resolve().then(async () => {
            let nextDeadline = Infinity;
            while (dirty && !stopped) {
                dirty = false;
                await consume();
                if (!stopped) nextDeadline = Math.min(await observePendingProvider(), await recoverRunning());
            }
            consecutiveFailures = 0;
            if (Number.isFinite(nextDeadline)) armDrainTimer(Math.max(0, nextDeadline - Date.now()));
        }).catch(() => {
            if (stopped) return;
            warn({ module: 'deployment_worker' }, 'Could not process hosted deployment receipt');
            armDrainTimer(resolveEqualJitterRetryDelayMs({ attempt: ++consecutiveFailures, baseCapMs: 5_000, maxCapMs: 60_000 }));
        }).finally(() => {
            active = null;
            if (dirty && !timer && (inFlightByDeploymentId.size < concurrency || allowAtCapacity)) wakeDrain(allowAtCapacity);
        });
    }

    function wake(rawHint?: string): void {
        if (stopped) return;
        const hint = parseHostedDeploymentWakeHint(rawHint);
        if (hint.kind === 'cancel') {
            const entry = inFlightByDeploymentId.get(hint.deploymentId);
            if (entry) {
                entry.drainWhenSettled = true;
                requestActiveCheck(entry);
                return;
            }
            wakeDrain(false);
            return;
        }
        if (hint.kind === 'enqueue') {
            if (inFlightByDeploymentId.has(hint.deploymentId)) return;
            const entry = inFlightByEnvironmentId.get(hint.environmentId);
            if (entry) {
                entry.drainWhenSettled = true;
                return;
            }
            wakeDrain(false);
            return;
        }
        if (hint.kind === 'target') {
            const entry = inFlightByDeploymentId.get(hint.deploymentId);
            if (entry) {
                requestActiveCheck(entry);
                return;
            }
            wakeDrain(false);
            return;
        }
        for (const entry of inFlightByDeploymentId.values()) requestActiveCheck(entry);
        wakeDrain(true);
    }

    const unsubscribe = subscribeHomeWorkerWake('deployment', wake, options.redisEnabled ?? false);
    wake();
    return {
        async settled() {
            while (active || inFlightByDeploymentId.size > 0) {
                if (active) await active;
                if (inFlightByDeploymentId.size > 0) {
                    await Promise.allSettled([...inFlightByDeploymentId.values()].map(entry => entry.promise));
                }
            }
        },
        async stop() {
            stopped = true;
            clearDrainTimer();
            unsubscribe();
            for (const entry of inFlightByDeploymentId.values()) entry.controller.abort();
            while (active || inFlightByDeploymentId.size > 0) {
                if (active) await active;
                for (const entry of inFlightByDeploymentId.values()) entry.controller.abort();
                if (inFlightByDeploymentId.size > 0) {
                    await Promise.allSettled([...inFlightByDeploymentId.values()].map(entry => entry.promise));
                }
            }
        },
    };
}
