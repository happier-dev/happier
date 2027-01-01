import { isDeepStrictEqual } from 'node:util';

import type { Prisma } from '@prisma/client';
import { armDeadlineTimer } from '@happier-dev/protocol/common/deadlineTimer';
import { readHealthCheckTransitionV1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { projectHealthCheckFailureFactV1 } from '@happier-dev/protocol/deployments/healthCheckFailureFactV1';
import { formatHealthCheckFailureSentence } from '@happier-dev/protocol/deployments/healthCheckFailureCopy';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';
import { readServerConfig } from '@happier-dev/protocol/serverConfig/serverConfigCodec';

import { submitHomeCheckAlert } from '@/app/activity/remoteAlerts/submitHomeCheckAlert';
import { markAutomationChangedTx } from '@/app/automations/automationCrudService';
import { admitHomeMonitorFailureInTx } from '@/app/automations/automationEventAdmissionService';
import { resolveAutomationPresetPoolSelections } from '@/app/automations/automationPresetPoolSelection';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import { loadDeploymentEnvironmentInTx } from '@/app/deployments/deploymentEnvironmentService';
import { readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import { BROKER_JOBS_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { BROKER_MACHINE_REPAIR_AUTOMATIC_ACTION_ID_V1, BrokerMachineRepairRestartSuccessV1Schema } from '@happier-dev/protocol/broker/brokerMachineRepairV1';
import type { ReadMachineDaemonPresence } from '@/app/machines/machineDaemonPresence';
import { parseStoredMaintenancePolicy, readManagedRepairWindow } from '@/app/machines/machineMaintenancePolicy';
import { isMachinePresenceFresh, machinePresenceStartupGraceEndsAt } from '@/app/presence/timeout';
import { resolveLimitTable } from '@/app/plans/accountLimits';
import { admitServerMonitorProbeInTx, readManagedRepairCapacityFailureInTx } from '@/app/plans/accountPlanEntitlement';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { acquireWorkflowPublicationLocksInTx } from '@/app/workflows/acquireWorkflowPublicationLocksInTx';
import { queuedScopedWorkflowRunsPublicationWhere } from '@/app/workflows/workflowPublicationAudience';
import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { warn } from '@/utils/logging/log';

import { homeMonitorAddress, publishHomeMonitorNotice, removeHomeMonitorNotice } from './homeMonitorNotices';
import type { probeHomeMonitor } from './homeMonitorProbe';
import { configuredHomeMonitorWhere, homeMonitorEnvironmentId, homeMonitorPresenceMachineWhere, managedRepairMonitorSubject, readStoredHomeMonitor, type StoredHomeMonitor } from './homeMonitorStorage';
import { subscribeHomeMonitorWake } from './homeMonitorWake';

class SupersededMonitorClaim extends Error {}

const activeHomeMonitorWhere = { ...configuredHomeMonitorWhere, scheduledAt: { not: null },
    automation: { enabled: true, deletedAt: null } };

function failureThreshold(definition: StoredHomeMonitor['definition']) {
    return definition.kind === 'heartbeat' ? definition.consecutiveFailuresBeforeAlerting
        : Math.max(2, definition.consecutiveFailuresBeforeAlerting);
}

function homeMonitorWaveObservations(claims: readonly Readonly<{
    trigger: { subjectKind: string | null; automation: { accountId: string } };
    state: StoredHomeMonitor;
}>[], checkedAt: number, automaticRepairReady: boolean) {
    const heartbeatTargets: { id: string; accountId: string }[] = [];
    const machineTargets: ReturnType<typeof homeMonitorPresenceMachineWhere>[] = [];
    const managedTargets = new Map<string, string>();
    for (const { trigger: { subjectKind, automation: { accountId } }, state } of claims) {
        const { definition } = state;
        if (definition.kind === 'heartbeat') {
            heartbeatTargets.push({ id: definition.target.webhookEndpointId, accountId });
        } else if (definition.kind === 'daemon_offline') {
            machineTargets.push(homeMonitorPresenceMachineWhere(accountId, definition.target.machineId));
            if (automaticRepairReady && subjectKind === managedRepairMonitorSubject
                && state.consecutiveFailures + 1 >= failureThreshold(definition)) {
                managedTargets.set(definition.target.machineId, accountId);
            }
        }
    }

    async function readHeartbeats() {
        const rows = await db.pluginWebhookEndpoint.findMany({
            where: { enabled: true, revokedAt: null, releasedAt: null, OR: heartbeatTargets },
            select: { id: true, accountId: true, lastAcceptedAt: true },
        });
        return new Map(rows.map(row => [row.id, row]));
    }

    async function readMachines() {
        const rows = await db.machine.findMany({
            where: { OR: machineTargets },
            select: { id: true, accountId: true, active: true, lastActiveAt: true, installationId: true,
                maintenancePolicyV1: true, repairServiceOccurrence: true },
        });
        return new Map(rows.map(row => [row.id, row]));
    }

    let heartbeats: ReturnType<typeof readHeartbeats> | undefined;
    let machines: ReturnType<typeof readMachines> | undefined;
    let repairs: ReturnType<typeof readRepairs> | undefined;

    async function readRepairs() {
        const eligible = new Set<string>();
        if (managedTargets.size > 0) {
            for (const [id, row] of await (machines ??= readMachines())) {
                if (managedTargets.get(id) !== row.accountId || !row.installationId || isMachinePresenceFresh(row, checkedAt)) continue;
                const window = readManagedRepairWindow(row, 'service', checkedAt, true);
                if (window.admitted) eligible.add(id);
            }
        }
        const credentials = eligible.size === 0 ? [] : await (await import('@/app/machines/managed/managedRepairCustody'))
            .readManagedRepairCredentialsForMachines([...eligible], true);
        return new Map(credentials.map(credential => [credential.machineId, credential]));
    }

    return {
        async heartbeat(accountId: string, id: string) {
            const row = (await (heartbeats ??= readHeartbeats())).get(id);
            return row?.accountId === accountId ? row.lastAcceptedAt : undefined;
        },
        async machine(accountId: string, id: string) {
            const row = (await (machines ??= readMachines())).get(id);
            return row?.accountId === accountId ? row : null;
        },
        async repair(machineId: string) {
            return (await (repairs ??= readRepairs())).get(machineId) ?? null;
        },
    };
}

/** One indexed deadline owner, with no standing timer on an empty queue. */
export function startHomeMonitorWorker(options: Readonly<{
    redisEnabled?: boolean;
    now?: () => number;
    arm?: (at: number, wake: () => void) => () => void;
    http?: Parameters<typeof probeHomeMonitor>[1]['http'];
    readMachinePresence?: ReadMachineDaemonPresence;
}> = {}) {
    if (!readServerConfig(process.env, SERVER_CONFIG.HAPPIER_HOME_MONITOR_WORKER_ENABLED)) {
        return { settled: async () => {}, stop: async () => {} };
    }
    const concurrency = readServerConfig(process.env, SERVER_CONFIG.HAPPIER_HOME_MONITOR_CONCURRENCY);
    const now = options.now ?? Date.now;
    const reconnectBy = machinePresenceStartupGraceEndsAt(now());
    const arm = options.arm ?? ((at, wake) => armDeadlineTimer(at, wake, { unref: true }));
    const controller = new AbortController();
    const running = new Map<string, Promise<void>>();
    const repairing = new Map<string, AbortController>();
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
        eventPluginId: true, eventLocalId: true, sourceSelectorId: true, definitionEnvelope: true, subjectKind: true,
        automation: { select: { accountId: true, scopeSessionId: true } },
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
        observations: ReturnType<typeof homeMonitorWaveObservations>,
    ): Promise<{ parked: boolean }> {
        const accountId = trigger.automation.accountId;
        const { definition } = state;
        if (trigger.subjectKind === managedRepairMonitorSubject) {
            if (definition.kind !== 'daemon_offline') return { parked: false };
            const machineId = definition.target.machineId;
            const machine = await observations.machine(accountId, machineId);
            const threshold = failureThreshold(definition);
            const status = machine && isMachinePresenceFresh(machine, checkedAt) ? 'up' : 'down';
            const change = readHealthCheckTransitionV1({ status,
                previousStatus: state.previousStatus === 'unknown' ? undefined : state.previousStatus,
                consecutiveFailures: state.consecutiveFailures, threshold });
            const consecutiveFailures = Math.min(change.consecutiveFailures, threshold);
            const previousStatus = change.settled ? status : state.previousStatus;
            if (previousStatus !== state.previousStatus || consecutiveFailures !== state.consecutiveFailures) {
                const saved = await db.automationTrigger.updateMany({ where: claimed,
                    data: { definitionEnvelope: JSON.stringify({ ...state, previousStatus, consecutiveFailures }) } });
                if (saved.count === 0) return { parked: false };
            }
            if (machine && status === 'down' && change.settled) {
                const credential = await observations.repair(machineId);
                if (credential?.installationId === machine.installationId && credential?.accountId === accountId) {
                    if (!selfHostedUnlimited) {
                        const failure = await inReadSnapshot(tx =>
                            readManagedRepairCapacityFailureInTx(tx, accountId, new Date(now()), waveEnv));
                        if (failure) return { parked: false };
                    }
                    const abort = new AbortController();
                    repairing.set(machineId, abort);
                    const signal = AbortSignal.any([controller.signal, abort.signal]);
                    try {
                        const { beginManagedServiceRestart, recordManagedServiceRestartOutcome, admitManagedRepairReboot,
                            recordManagedRepairRebootOutcome } = await import('@/app/machines/machineAutomaticRestart');
                        const { BROKER_REPAIR_CUSTODY, projectManagedRepairTrust, runAdmittedManagedRepairSsh } =
                            await import('@/app/machines/managed/managedRepairCustody');
                        const source = { accountId, machineId, installationId: credential.installationId };
                        const admission = { source, setupId: credential.setupId, automatic: true, signal };
                        if (signal.aborted) return { parked: false };
                        if (credential.sealedKey === BROKER_REPAIR_CUSTODY) {
                            const pin = parseStoredMaintenancePolicy(machine.maintenancePolicyV1).repairPermission;
                            if (!pin) return { parked: false };
                            const restart = await beginManagedServiceRestart({ ...admission, atMs: now() });
                            if (!restart.ok) return { parked: false };
                            const { submitPrivateBrokerRequest } = await import('@/app/deployments/privateBroker/submitPrivateBrokerOperation');
                            const { brokerId, permissionId, permissionDigest } = pin;
                            const answer = await submitPrivateBrokerRequest(BROKER_JOBS_PATH_V1, {
                                occurrence: { v: 1, brokerId, homeId: credential.homeId, kind: 'schedule',
                                    permission: { permissionId, permissionDigest }, ownerAccountId: accountId,
                                    actionId: BROKER_MACHINE_REPAIR_AUTOMATIC_ACTION_ID_V1, scheduledFor: checkedAt },
                                input: { machineId, installationId: source.installationId },
                            }, BrokerMachineRepairRestartSuccessV1Schema, signal, waveEnv);
                            const result = answer.ok
                                ? await projectManagedRepairTrust(credential, answer.result)
                                : answer.errorCode === 'broker_operation_outcome_uncertain' ? { outcome: 'dispatched' as const } : null;
                            const definitivelyRefused = !answer.ok && !signal.aborted
                                && answer.errorCode !== 'broker_operation_outcome_uncertain'
                                // A service that could not be reached refused nothing; the next window tries again.
                                && answer.errorCode !== 'broker_operation_unavailable';
                            await recordManagedServiceRestartOutcome(restart.receipt, result, now(), { definitivelyRefused });
                            return { parked: false };
                        }
                        const status = (await runAdmittedManagedRepairSsh({ credential, command: 'status', signal })).outcome;
                        if (signal.aborted || (status !== 'service_active' && status !== 'service_failed')) return { parked: false };
                        const restart = await beginManagedServiceRestart({ ...admission, atMs: now() });
                        if (!restart.ok) return { parked: false };
                        const result = signal.aborted ? null : await runAdmittedManagedRepairSsh({ credential, command: 'restart', signal });
                        await recordManagedServiceRestartOutcome(restart.receipt, result, now());
                        if (result?.outcome === 'service_failed' && !signal.aborted) {
                            const reboot = await admitManagedRepairReboot({ ...admission, atMs: now() });
                            if (reboot.ok) {
                                const dispatched = signal.aborted ? null
                                    : await runAdmittedManagedRepairSsh({ credential, command: 'reboot', signal });
                                await recordManagedRepairRebootOutcome(reboot.receipt, dispatched);
                            }
                        }
                    } finally {
                        if (repairing.get(machineId) === abort) repairing.delete(machineId);
                    }
                }
            }
            return { parked: false };
        }
        // Self-hosted servers (no paid plans configured) admit in 0 DB queries.
        if (!selfHostedUnlimited) {
            const probeAdmission = await inTx(async tx => {
                const result = await admitServerMonitorProbeInTx(tx, accountId, waveEnv, new Date(checkedAt));
                if (!result.ok && result.park) {
                    await tx.automationTrigger.updateMany({ where: claimed, data: { scheduledAt: null } });
                }
                return result;
            });
            if (!probeAdmission.ok) return { parked: probeAdmission.park === true };
        }
        const notice = { accountId, automationId: trigger.automationId, triggerId: trigger.id,
            name: state.definition.name?.trim() || homeMonitorAddress(state.definition) };
        const noticeFailed = (error: unknown) => {
            if (!(error instanceof SupersededMonitorClaim)) warn({ module: 'home-monitor', triggerId: trigger.id,
                errorName: error instanceof Error ? error.name : undefined }, 'Failed to write Home check Inbox notice');
        };
        // A page that shows this check re-reads it when what it says changes.
        const saveChanged = async (tx: Tx, next: StoredHomeMonitor) => {
            const saved = await tx.automationTrigger.updateMany({ where: claimed, data: { definitionEnvelope: JSON.stringify(next) } });
            if (saved.count > 0) await markAutomationChangedTx(tx, { accountId, automationId: trigger.automationId,
                savedCheckEnvironmentId: homeMonitorEnvironmentId(next) });
            return saved.count > 0;
        };
        const alert = async (status: NonNullable<StoredHomeMonitor['pending']>['status'], failures: number, cause: StoredHomeMonitor['cause']) => {
            // A failure still waiting for its Run keeps the time it was first seen, so it starts one Run.
            const pending = { dueMs: due.getTime(), ...state.pending, status };
            // The person hears of a failure once, unless it started a Run that tells the rest.
            const presetPoolSelections = options.readMachinePresence ? await resolveAutomationPresetPoolSelections({ accountId,
                readMachinePresence: options.readMachinePresence,
                requests: [{ automationId: trigger.automationId, requestKey: `${trigger.id}:${pending.dueMs}` }] }) : undefined;
            const tellsPerson = await inTx(async tx => {
                await acquireWorkflowPublicationLocksInTx(tx, {
                    accountId, automationIds: [trigger.automationId],
                    ...(trigger.automation.scopeSessionId === null ? {} : {
                        runWhere: queuedScopedWorkflowRunsPublicationWhere(accountId, [trigger.id]),
                    }),
                }, { intent: 'exclusive' });
                const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, 'exclusive');
                const retained = { ...state, cause, pending, consecutiveFailures: failures };
                const updated = await tx.automationTrigger.updateMany({ where: claimed,
                    data: { definitionEnvelope: JSON.stringify(retained) } });
                if (updated.count === 0) return null;
                if (fence.status !== 'ready') return state.pending ? null : retained;
                const result = await admitHomeMonitorFailureInTx({ tx, accountId, accountFence: fence, trigger, presetPoolSelections, scopeSessionId: trigger.automation.scopeSessionId, definition: state.definition,
                    due: new Date(pending.dueMs), now: new Date(checkedAt) });
                // A check that starts nothing keeps its result and has nothing to wait for.
                const observed = result?.kind === 'ineligible' && result.reason === 'observationOnly';
                if (!observed && (!result || result.kind === 'ineligible')) {
                    if (!state.pending) warn({ module: 'home-monitor', triggerId: trigger.id,
                        reason: result?.reason }, 'Home monitor transition awaiting Automation admission');
                    const reason = result?.reason ?? pending.reason;
                    const next = { ...retained, pending: { ...pending, reason } };
                    if (reason !== state.pending?.reason || status !== state.pending?.status || !isDeepStrictEqual(cause, state.cause)) {
                        await saveChanged(tx, next);
                    }
                    return state.pending ? null : next;
                }
                const next = { ...retained, previousStatus: pending.status, pending: undefined };
                await saveChanged(tx, next);
                return observed && !state.pending ? next : null;
            });
            if (tellsPerson) {
                const reason = formatHealthCheckFailureSentence(projectHealthCheckFailureFactV1(cause), checkedAt);
                // Commit the notice and its link together. Failure here cannot undo the recorded check result.
                await inTx(async tx => {
                    // Placement and deletion read the current trigger after taking the Account fence.
                    await acquireAccountChangePublicationLocksInTx(tx, [accountId], { intent: 'exclusive', includeSingleAccount: true });
                    // Only a check of a production Environment the person can read asks for them now. Any other is an update.
                    const environmentId = homeMonitorEnvironmentId(state);
                    const serverId = environmentId ? await readCurrentServerIdentityId(process.env, tx) : null;
                    const environment = environmentId && serverId
                        ? await loadDeploymentEnvironmentInTx(tx, accountId, serverId, environmentId) : null;
                    const openNoticeId = await publishHomeMonitorNotice({ ...notice, body: reason }, 'open', tx,
                        environment?.ok === true && environment.row.protection === 'production');
                    if (!openNoticeId) return;
                    const saved = await tx.automationTrigger.updateMany({ where: claimed,
                        data: { definitionEnvelope: JSON.stringify({ ...tellsPerson, openNoticeId }) } });
                    if (saved.count === 0) throw new SupersededMonitorClaim();
                }, { transactionClass: 'artifact-create' }).catch(noticeFailed);
                await submitHomeCheckAlert({ accountId, automationId: trigger.automationId, triggerId: trigger.id }, reason);
            }
        };
        let lastAcceptedAt: Date | null | undefined;
        let machinePresence: Parameters<typeof probeHomeMonitor>[1]['machinePresence'];
        const threshold = failureThreshold(definition);
        if (definition.kind === 'heartbeat') {
            lastAcceptedAt = await observations.heartbeat(accountId, definition.target.webhookEndpointId);
        } else if (definition.kind === 'daemon_offline') {
            machinePresence = await observations.machine(accountId, definition.target.machineId);
        }
        const { probeHomeMonitor } = await import('./homeMonitorProbe');
        const probe = { now, signal: controller.signal, lastAcceptedAt: lastAcceptedAt === null ? null : lastAcceptedAt?.getTime(), machinePresence, http: options.http };
        const outcome = await probeHomeMonitor(definition, probe);
        const intervalMs = definition.intervalSeconds * 1_000;
        if (definition.kind === 'heartbeat' && outcome.status === 'down' && checkedAt - due.getTime() > intervalMs) {
            // Paused, or the Home was off or busy. A job that was on time at the last look gets one more interval to ping.
            const lastLook = await probeHomeMonitor(definition, { ...probe, now: () => due.getTime() - intervalMs });
            if (lastLook.status === 'up') return { parked: false };
        }
        const refused = outcome.status === 'unavailable';
        const status = refused ? 'unknown' : outcome.status;
        const change = readHealthCheckTransitionV1({
            // A check without a result starts over, so its first failure still counts.
            status, previousStatus: state.previousStatus === 'unknown' ? undefined : state.previousStatus, consecutiveFailures: state.consecutiveFailures,
            threshold,
        });
        const failures = Math.min(change.consecutiveFailures, threshold);
        // An unavailable probe invalidates an earlier good result. A failure stays until it answers.
        const lostResult = refused && !state.pending && (state.previousStatus === undefined || state.previousStatus === 'up');
        const previousStatus = change.settled || lostResult ? status : state.previousStatus;
        const cause = change.settled && !refused ? outcome.cause : state.cause;
        if (change.transition === 'failed') {
            await alert(status, failures, cause);
            return { parked: false };
        }
        // A recovery starts nothing: it is the check's new result, and ends an alert that could not start.
        let next = state;
        if (previousStatus !== state.previousStatus || (change.settled && state.pending) || !isDeepStrictEqual(cause, state.cause)) {
            next = { ...state, previousStatus, cause, consecutiveFailures: failures, pending: undefined };
            if (!await inTx(tx => saveChanged(tx, next))) return { parked: false };
        } else if (failures !== state.consecutiveFailures) {
            next = { ...state, consecutiveFailures: failures };
            const saved = await db.automationTrigger.updateMany({ where: claimed, data: { definitionEnvelope: JSON.stringify(next) } });
            if (saved.count === 0) return { parked: false };
        }
        if (status === 'up' && next.openNoticeId && await removeHomeMonitorNotice(accountId, next.openNoticeId)) {
            // Keep the link until the recovery entry commits, so the next check can finish either write.
            await inTx(async tx => {
                await acquireAccountChangePublicationLocksInTx(tx, [accountId], { intent: 'exclusive', includeSingleAccount: true });
                if (!await publishHomeMonitorNotice(notice, 'recovered', tx)) return;
                const saved = await tx.automationTrigger.updateMany({ where: claimed,
                    data: { definitionEnvelope: JSON.stringify({ ...next, openNoticeId: undefined }) } });
                if (saved.count === 0) throw new SupersededMonitorClaim();
            }, { transactionClass: 'artifact-create' }).catch(noticeFailed);
        }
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
            const waveCheckedAt = now();
            type DueTrigger = (typeof batch)[number];
            type InvalidClaim = Readonly<{ trigger: DueTrigger; due: Date }>;
            type ValidClaim = Readonly<{
                trigger: DueTrigger;
                state: StoredHomeMonitor;
                due: Date;
                nextDeadline: Date;
                identity: typeof activeHomeMonitorWhere & Readonly<{ id: string; revision: number }>;
            }>;

            const invalidClaims: InvalidClaim[] = [];
            const validClaims: ValidClaim[] = [];
            const remainingCapacity = Math.max(0, concurrency - running.size);
            for (const trigger of batch) {
                if (controller.signal.aborted) break;
                const due = trigger.scheduledAt;
                if (!due) continue;
                const state = readStoredHomeMonitor(trigger.definitionEnvelope);
                if (!state) {
                    warn({ module: 'home-monitor', triggerId: trigger.id }, 'Home monitor definition is invalid');
                    invalidClaims.push({ trigger, due });
                    filledBatch = true;
                    continue;
                }
                if (validClaims.length >= remainingCapacity) break;
                validClaims.push({
                    trigger,
                    state,
                    due,
                    nextDeadline: new Date(waveCheckedAt + state.definition.intervalSeconds * 1_000),
                    identity: { ...activeHomeMonitorWhere, id: trigger.id, revision: trigger.revision },
                });
            }

            if (invalidClaims.length === 1) {
                const { trigger, due } = invalidClaims[0]!;
                await db.automationTrigger.updateMany({
                    where: { ...activeHomeMonitorWhere, id: trigger.id, revision: trigger.revision, scheduledAt: due },
                    data: { enabled: false, scheduledAt: null },
                });
            } else if (invalidClaims.length > 1) {
                for (const chunk of portableQueryChunks({ values: invalidClaims, bindingsPerValue: 3, fixedBindings: 6 })) {
                    await db.automationTrigger.updateMany({
                        where: {
                            ...activeHomeMonitorWhere,
                            OR: chunk.map(({ trigger, due }) => ({ id: trigger.id, revision: trigger.revision, scheduledAt: due })),
                        },
                        data: { enabled: false, scheduledAt: null },
                    });
                }
            }

            const observations = homeMonitorWaveObservations(validClaims, waveCheckedAt, waveCheckedAt >= reconnectBy);
            const startClaimedJob = (entry: ValidClaim): void => {
                if (controller.signal.aborted || running.size >= concurrency) return;
                const claimed = { ...entry.identity, scheduledAt: entry.nextDeadline };
                let parked = false;
                const job = runClaimedTrigger(
                    entry.trigger, entry.state, claimed, entry.due, waveCheckedAt, waveEnv!, selfHostedUnlimited, observations,
                ).then(
                    (outcome) => { parked = outcome.parked; },
                    (error: unknown) => {
                        if (!controller.signal.aborted) reportFailure(error, entry.trigger.id);
                    },
                ).finally(() => {
                    running.delete(entry.trigger.id);
                    if (controller.signal.aborted) return;
                    if (queueMayHaveMoreDue || dirty) {
                        wake();
                    } else if (!parked) {
                        if (active) {
                            earliestCompletedUnparkedAtMs = Math.min(earliestCompletedUnparkedAtMs, entry.nextDeadline.getTime());
                        } else if (entry.nextDeadline.getTime() < armedTimerAtMs) {
                            armNextWake(entry.nextDeadline.getTime());
                        }
                    }
                });
                running.set(entry.trigger.id, job);
            };

            // Group valid claims by identical nextDeadline so same-interval bursts claim in 1 atomic UPDATE.
            // If concurrent contention claims only a strict subset of a group, roll back the group tx and fall back to per-row CAS.
            const claimsByNextDeadline = new Map<number, ValidClaim[]>();
            for (const entry of validClaims) {
                const key = entry.nextDeadline.getTime();
                const group = claimsByNextDeadline.get(key);
                if (group) group.push(entry);
                else claimsByNextDeadline.set(key, [entry]);
            }

            class PartialClaimContention extends Error {}
            for (const group of claimsByNextDeadline.values()) {
                if (controller.signal.aborted || running.size >= concurrency) break;
                const nextDeadline = group[0]!.nextDeadline;
                if (group.length === 1) {
                    const entry = group[0]!;
                    const claim = await db.automationTrigger.updateMany({
                        where: { ...entry.identity, scheduledAt: entry.due },
                        data: { scheduledAt: nextDeadline },
                    });
                    if (claim.count === 1 && !controller.signal.aborted) startClaimedJob(entry);
                    continue;
                }
                for (const chunk of portableQueryChunks({ values: group, bindingsPerValue: 3, fixedBindings: 6 })) {
                    if (controller.signal.aborted || running.size >= concurrency) break;
                    let batchOutcome: 'all' | 'none' | 'partial' = 'partial';
                    try {
                        batchOutcome = await inTx(async (tx) => {
                            const claim = await tx.automationTrigger.updateMany({
                                where: {
                                    ...activeHomeMonitorWhere,
                                    OR: chunk.map(({ trigger, due }) => ({ id: trigger.id, revision: trigger.revision, scheduledAt: due })),
                                },
                                data: { scheduledAt: nextDeadline },
                            });
                            if (claim.count === chunk.length) return 'all' as const;
                            if (claim.count === 0) return 'none' as const;
                            throw new PartialClaimContention();
                        });
                    } catch (error) {
                        if (!(error instanceof PartialClaimContention)) throw error;
                        batchOutcome = 'partial';
                    }
                    if (batchOutcome === 'all') {
                        for (const entry of chunk) startClaimedJob(entry);
                    } else if (batchOutcome === 'partial') {
                        for (const entry of chunk) {
                            if (controller.signal.aborted || running.size >= concurrency) break;
                            const claim = await db.automationTrigger.updateMany({
                                where: { ...entry.identity, scheduledAt: entry.due },
                                data: { scheduledAt: nextDeadline },
                            });
                            if (claim.count === 1 && !controller.signal.aborted) startClaimedJob(entry);
                        }
                    }
                }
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

    const unsubscribe = subscribeHomeMonitorWake(cancelRepairMachineId => {
        if (cancelRepairMachineId) repairing.get(cancelRepairMachineId)?.abort();
        wake();
    }, options.redisEnabled ?? false);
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
