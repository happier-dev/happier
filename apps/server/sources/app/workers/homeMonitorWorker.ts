import type { Prisma } from '@prisma/client';
import { armDeadlineTimer } from '@happier-dev/protocol/common/deadlineTimer';
import { readHealthCheckTransitionV1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';
import { readServerConfig } from '@happier-dev/protocol/serverConfig/serverConfigCodec';

import { admitHomeMonitorTransitionInTx } from '@/app/automations/automationEventAdmissionService';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import { readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import { resolveLimitTable } from '@/app/plans/accountLimits';
import { admitServerMonitorProbeInTx } from '@/app/plans/accountPlanEntitlement';
import { acquireWorkflowPublicationLocksInTx } from '@/app/workflows/acquireWorkflowPublicationLocksInTx';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { warn } from '@/utils/logging/log';

import type { probeHomeMonitor } from './homeMonitorProbe';
import { BUNDLED_HOME_MONITOR_DAEMON_SUBJECT, BUNDLED_HOME_MONITOR_SUBJECT_KINDS, configuredHomeMonitorWhere,
    homeMonitorPresenceMachineWhere, isMachineBoundHomeMonitor, readStoredHomeMonitor, type StoredHomeMonitor } from './homeMonitorStorage';
import { subscribeHomeMonitorWake } from './homeMonitorWake';

const activeHomeMonitorWhere = { ...configuredHomeMonitorWhere, scheduledAt: { not: null },
    automation: { enabled: true, deletedAt: null } };

/** One indexed deadline owner, with no standing timer on an empty queue. */
export function startHomeMonitorWorker(options: Readonly<{
    redisEnabled?: boolean;
    now?: () => number;
    arm?: (at: number, wake: () => void) => () => void;
    http?: Parameters<typeof probeHomeMonitor>[1]['http'];
}> = {}) {
    if (!readServerConfig(process.env, SERVER_CONFIG.HAPPIER_HOME_MONITOR_WORKER_ENABLED)) {
        return { settled: async () => {}, stop: async () => {} };
    }
    const concurrency = readServerConfig(process.env, SERVER_CONFIG.HAPPIER_HOME_MONITOR_CONCURRENCY);
    const now = options.now ?? Date.now;
    const arm = options.arm ?? ((at, wake) => armDeadlineTimer(at, wake, { unref: true }));
    const controller = new AbortController();
    const running = new Map<string, Promise<void>>();
    let active: Promise<void> | null = null;
    let cancelTimer: (() => void) | null = null;
    let armedTimerAtMs = Number.POSITIVE_INFINITY;
    let earliestCompletedUnparkedAtMs = Number.POSITIVE_INFINITY;
    let dirty = false;
    let queueMayHaveMoreDue = false;

    function armNextWake(atMs: number): void {
        cancelTimer?.();
        armedTimerAtMs = atMs;
        cancelTimer = arm(atMs, wake);
    }

    function armDrainIdleWake(due: Date | null | undefined): void {
        const nextAtMs = Math.min(due?.getTime() ?? Number.POSITIVE_INFINITY, earliestCompletedUnparkedAtMs);
        earliestCompletedUnparkedAtMs = Number.POSITIVE_INFINITY;
        if (Number.isFinite(nextAtMs)) armNextWake(nextAtMs);
    }

    function clearNextWake(): void {
        cancelTimer?.();
        cancelTimer = null;
        armedTimerAtMs = Number.POSITIVE_INFINITY;
    }

    const triggerSelect = {
        id: true, automationId: true, revision: true, scheduledAt: true, kind: true,
        eventPluginId: true, eventLocalId: true, sourceSelectorId: true, definitionEnvelope: true, subjectKind: true, subjectKey: true,
        automation: { select: { accountId: true } },
    } as const;

    function findNextTrigger() {
        return db.automationTrigger.findFirst({
            where: { ...activeHomeMonitorWhere, ...(running.size ? { id: { notIn: [...running.keys()] } } : {}) },
            orderBy: [{ scheduledAt: 'asc' }, { id: 'asc' }],
            select: triggerSelect,
        });
    }

    function findDueTriggers(atMs: number, take: number, excludeIds: readonly string[] = []) {
        const excluded = running.size > 0 || excludeIds.length > 0
            ? [...new Set([...running.keys(), ...excludeIds])]
            : [];
        return db.automationTrigger.findMany({
            where: {
                ...activeHomeMonitorWhere,
                scheduledAt: { lte: new Date(atMs) },
                ...(excluded.length > 0 ? { id: { notIn: excluded } } : {}),
            },
            orderBy: [{ scheduledAt: 'asc' }, { id: 'asc' }],
            take,
            select: triggerSelect,
        });
    }

    async function runClaimedTrigger(
        trigger: NonNullable<Awaited<ReturnType<typeof findNextTrigger>>>,
        state: StoredHomeMonitor,
        claimed: Prisma.AutomationTriggerWhereInput,
        due: Date,
        checkedAt: number,
        waveEnv: NodeJS.ProcessEnv,
        selfHostedUnlimited: boolean,
    ): Promise<{ parked: boolean }> {
        const accountId = trigger.automation.accountId;
        const bundled = BUNDLED_HOME_MONITOR_SUBJECT_KINDS.some(kind => kind === trigger.subjectKind);
        const bundledMachineId = bundled ? trigger.subjectKey ?? undefined : undefined;
        if (bundled && (trigger.subjectKind !== BUNDLED_HOME_MONITOR_DAEMON_SUBJECT
            || !bundledMachineId || !isMachineBoundHomeMonitor(state.definition, bundledMachineId))) {
            await db.automationTrigger.updateMany({ where: claimed, data: { scheduledAt: null } });
            return { parked: true };
        }
        // Self-hosted servers (no paid plans configured) with non-bundled monitors admit in 0 DB queries.
        if (!selfHostedUnlimited || bundledMachineId !== undefined) {
            const probeAdmission = await inTx(async tx => {
                const result = await admitServerMonitorProbeInTx(tx, accountId, waveEnv, new Date(checkedAt),
                    { bundledMachineId, pendingTransition: state.pending !== undefined });
                if (!result.ok && result.park) {
                    await tx.automationTrigger.updateMany({ where: claimed, data: { scheduledAt: null } });
                }
                return result;
            });
            if (!probeAdmission.ok) return { parked: probeAdmission.park === true };
        }
        const settle = async (pending: NonNullable<StoredHomeMonitor['pending']>, failures: number) => {
            await inTx(async tx => {
                await acquireWorkflowPublicationLocksInTx(tx, { accountId, automationIds: [trigger.automationId] }, { intent: 'exclusive' });
                const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, 'exclusive');
                const retained = { ...state, pending, consecutiveFailures: failures };
                const updated = await tx.automationTrigger.updateMany({ where: claimed,
                    data: { definitionEnvelope: JSON.stringify(retained) } });
                if (updated.count === 0 || fence.status !== 'ready') return;
                const result = await admitHomeMonitorTransitionInTx({ tx, accountId, trigger, definition: state.definition, bundledMachineId,
                    due: new Date(pending.dueMs), transition: pending.transition, now: new Date(checkedAt) });
                if (!result || result.kind === 'ineligible') {
                    if (!state.pending) warn({ module: 'home-monitor', triggerId: trigger.id,
                        reason: result?.reason }, 'Home monitor transition awaiting Automation admission');
                    return;
                }
                await tx.automationTrigger.updateMany({ where: claimed, data: {
                    definitionEnvelope: JSON.stringify({ ...retained, previousStatus: pending.status, pending: undefined }),
                } });
            });
        };
        if (state.pending) {
            await settle(state.pending, state.consecutiveFailures);
            return { parked: false };
        }
        const { definition } = state;
        let lastAcceptedAt: Date | null | undefined;
        let machinePresence: Parameters<typeof probeHomeMonitor>[1]['machinePresence'];
        let threshold = Math.max(2, definition.consecutiveFailuresBeforeAlerting);
        if (definition.kind === 'heartbeat') {
            const receipt = await db.pluginWebhookEndpoint.findFirst({
                where: { id: definition.target.webhookEndpointId, accountId, enabled: true, revokedAt: null, releasedAt: null },
                select: { lastAcceptedAt: true },
            });
            lastAcceptedAt = receipt?.lastAcceptedAt;
            threshold = definition.consecutiveFailuresBeforeAlerting;
        } else if (definition.kind === 'daemon_offline') {
            machinePresence = await db.machine.findFirst({
                where: homeMonitorPresenceMachineWhere(accountId, definition.target.machineId), select: { active: true, lastActiveAt: true },
            });
        }
        const { probeHomeMonitor } = await import('./homeMonitorProbe');
        const outcome = await probeHomeMonitor(definition, {
            now, signal: controller.signal, lastAcceptedAt: lastAcceptedAt?.getTime(), machinePresence, http: options.http,
        });
        const status = outcome.status === 'unavailable' ? 'unknown' : outcome.status;
        const change = readHealthCheckTransitionV1({
            status, previousStatus: state.previousStatus, consecutiveFailures: state.consecutiveFailures,
            threshold,
        });
        const failures = Math.min(change.consecutiveFailures, threshold);
        const previousStatus = change.settled ? status : state.previousStatus;
        if (change.transition) {
            await settle({ dueMs: due.getTime(), transition: change.transition, status }, failures);
            return { parked: false };
        }
        if (failures === state.consecutiveFailures && previousStatus === state.previousStatus) return { parked: false };
        await db.automationTrigger.updateMany({ where: claimed,
            data: { definitionEnvelope: JSON.stringify({ ...state, previousStatus, consecutiveFailures: failures }) } });
        return { parked: false };
    }

    async function drain(): Promise<void> {
        let waveEnv: NodeJS.ProcessEnv | undefined;
        let selfHostedUnlimited = false;
        let seenDueInPass = false;

        while (!controller.signal.aborted && running.size < concurrency) {
            dirty = false;
            const needed = concurrency - running.size;
            let batch: NonNullable<Awaited<ReturnType<typeof findNextTrigger>>>[];

            if (!seenDueInPass && running.size === 0) {
                const first = await findNextTrigger();
                if (controller.signal.aborted) return;
                const due = first?.scheduledAt;
                if (!first || !due || due.getTime() > now()) {
                    if (dirty) continue;
                    queueMayHaveMoreDue = false;
                    armDrainIdleWake(due);
                    return;
                }
                seenDueInPass = true;
                if (needed > 1) {
                    const more = await findDueTriggers(now(), needed - 1, [first.id]);
                    if (controller.signal.aborted) return;
                    batch = [first, ...more];
                } else {
                    batch = [first];
                }
            } else {
                batch = await findDueTriggers(now(), needed);
                if (controller.signal.aborted) return;
                if (batch.length === 0) {
                    const next = await findNextTrigger();
                    if (controller.signal.aborted) return;
                    const due = next?.scheduledAt;
                    if (!next || !due || due.getTime() > now()) {
                        if (dirty) continue;
                        queueMayHaveMoreDue = false;
                        armDrainIdleWake(due);
                        return;
                    }
                    batch = [next];
                }
                seenDueInPass = true;
            }

            if (waveEnv === undefined) {
                waveEnv = await readHomeEffectiveEnv();
                if (controller.signal.aborted) return;
                const table = resolveLimitTable(waveEnv);
                selfHostedUnlimited = table.ok && table.plans.size === 0;
            }

            let filledBatch = batch.length >= needed;
            for (const trigger of batch) {
                if (controller.signal.aborted || running.size >= concurrency) break;
                const due = trigger.scheduledAt;
                if (!due) continue;
                const checkedAt = now();
                const state = readStoredHomeMonitor(trigger.definitionEnvelope);
                const identity = { ...activeHomeMonitorWhere, id: trigger.id, revision: trigger.revision };
                const current = { ...identity, scheduledAt: due };
                if (!state) {
                    warn({ module: 'home-monitor', triggerId: trigger.id }, 'Home monitor definition is invalid');
                    await db.automationTrigger.updateMany({ where: current, data: { enabled: false, scheduledAt: null } });
                    filledBatch = true;
                    continue;
                }
                // Advance the due cursor before opening a socket. Only the successful owner may probe.
                // A stopped process leaves the row eligible again at the next normal check.
                const nextDeadline = new Date(checkedAt + state.definition.intervalSeconds * 1_000);
                const claim = await db.automationTrigger.updateMany({ where: current, data: { scheduledAt: nextDeadline } });
                if (claim.count === 0 || controller.signal.aborted) continue;
                const claimed = { ...identity, scheduledAt: nextDeadline };
                let parked = false;
                const job = runClaimedTrigger(trigger, state, claimed, due, checkedAt, waveEnv, selfHostedUnlimited).then(
                    (outcome) => { parked = outcome.parked; },
                    (error: unknown) => {
                        if (!controller.signal.aborted) reportFailure(error, trigger.id);
                    },
                ).finally(() => {
                    running.delete(trigger.id);
                    if (controller.signal.aborted) return;
                    if (queueMayHaveMoreDue || dirty) {
                        wake();
                    } else if (!parked) {
                        if (active) {
                            earliestCompletedUnparkedAtMs = Math.min(earliestCompletedUnparkedAtMs, nextDeadline.getTime());
                        } else if (nextDeadline.getTime() < armedTimerAtMs) {
                            armNextWake(nextDeadline.getTime());
                        }
                    }
                });
                running.set(trigger.id, job);
            }

            if (running.size >= concurrency) {
                queueMayHaveMoreDue = true;
                return;
            }
            if (!filledBatch) {
                const next = await findNextTrigger();
                if (controller.signal.aborted) return;
                const due = next?.scheduledAt;
                if (!next || !due || due.getTime() > now()) {
                    if (dirty) continue;
                    queueMayHaveMoreDue = false;
                    armDrainIdleWake(due);
                    return;
                }
            }
        }
    }

    function reportFailure(error: unknown, triggerId?: string): void {
        warn({ module: 'home-monitor', triggerId, errorName: error instanceof Error ? error.name : 'unknown',
            ...(error && typeof error === 'object' && 'code' in error ? { code: error.code } : {}) },
            triggerId ? 'Home monitor check failed' : 'Home monitor pass failed');
    }

    function wake(): void {
        if (controller.signal.aborted) return;
        clearNextWake();
        dirty = true;
        if (active || running.size >= concurrency) return;
        active = drain().catch((error: unknown) => {
            if (controller.signal.aborted) return;
            reportFailure(error);
            // Reuse the Automation schedule worker's database recovery cadence.
            armNextWake(now() + 10_000);
        }).finally(() => {
            active = null;
            if (dirty && !cancelTimer) wake();
        });
    }

    const unsubscribe = subscribeHomeMonitorWake(wake, options.redisEnabled ?? false);
    wake();
    async function settled(): Promise<void> {
        while (active || running.size) await Promise.all([active, ...running.values()]);
    }
    return {
        settled,
        async stop(): Promise<void> {
            controller.abort();
            unsubscribe();
            clearNextWake();
            await settled();
        },
    };
}
