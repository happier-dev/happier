import { isPersistentMachine, type MachineKind } from '@happier-dev/protocol/machines/machineKind';
import { readServerConfig } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';

import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { markAccountsChanged } from '@/app/changes/markAccountChanged';
import { settleDeploymentsOnControllerOffline } from '@/app/deployments/deploymentService';
import { readTransactionDatabaseTime } from '@/storage/transactionDatabaseTime';
import { db } from "@/storage/db";
import { shutdownSignal } from "@/utils/process/shutdown";
import {
    buildMachineActivityEphemeral,
    buildSessionActivityEphemeral,
    buildUpdateSessionUpdate,
    eventRouter,
} from "@/app/events/eventRouter";
import { isRetryableSqliteWriteError } from "@/storage/sqliteRetryClassifier";
import { readDatabaseErrorCode } from "@/storage/transactionErrors";
import { warn } from "@/utils/logging/log";
import { randomKeyNaked } from "@/utils/keys/randomKeyNaked";
import {
    loadSessionTranscriptPublicationRecipientProjection,
    projectSessionTranscriptPublicationRealtimeProjection,
} from "@/app/session/sessionTranscriptPublicationPolicy";
import { expireSessionPublisherCandidates, retryHomePublisherRetirements } from "./sessionPublisherPresence";
import { emitPendingActivationHint } from "@/app/session/pending/publishPendingMutation";
import { recordSubmittedMachineOfflineNotice } from '@/app/activity/machineRestartNoticeOutages';
import { submitMachineRemoteAlerts } from '@/app/activity/remoteAlerts/submitMachineRemoteAlerts';
import { lockMachinePresenceInTx, markMachinePresenceInactive, type MachinePresenceRow } from './persistMachinePresence';
import { inTx, type Tx } from '@/storage/inTx';
import { resolveCurrentMachineRecipientAccountIdsInTx } from '@/app/machines/machineAccess';
import type { MachineDaemonPresenceSource, ReadMachineDaemonPresence } from '@/app/machines/machineDaemonPresence';
import type { PresenceDeadlineNotification } from './presenceDeadlineNotification';
import { expireAutomaticMachineRestart, listAutomaticMachineRestartDeadlines,
    type AutomaticRestartReceipt } from '@/app/machines/machineAutomaticRestart';
import { retainMachinePresenceTransitionInTx } from './machinePresenceTransitions';
import { isPendingMachineCaretaking, readMachineCaretakingEnrollment, recordMachineCaretakingOutageInTx,
    retainPendingMachineCaretakingInTx, listPendingMachineCaretaking } from './machineCaretaking';
import { withWebLatencyProducerTrace } from '@/utils/webLatencyTrace';

export interface PresenceTimeoutConfig {
    sessionTimeoutMs: number;
    machineTimeoutMs: number;
    tickMs: number;
}

/** Bounded per-transaction expiry chunk so mass-disconnect waves cannot exceed interactive tx budgets. */
export const SESSION_PRESENCE_EXPIRY_BATCH_SIZE = 250;
/** Bounded keyset page size for startup active Machine deadline enrollment. */
export const MACHINE_PRESENCE_BOOTSTRAP_PAGE_SIZE = 1_000;

export function resolvePresenceTimeoutConfig(env: NodeJS.ProcessEnv = process.env): PresenceTimeoutConfig {
    return {
        sessionTimeoutMs: readServerConfig(env, SERVER_CONFIG.HAPPIER_PRESENCE_SESSION_TIMEOUT_MS),
        machineTimeoutMs: readServerConfig(env, SERVER_CONFIG.HAPPIER_PRESENCE_MACHINE_TIMEOUT_MS),
        tickMs: readServerConfig(env, SERVER_CONFIG.HAPPIER_PRESENCE_TIMEOUT_TICK_MS),
    };
}

export function isSessionPresenceFresh(input: Readonly<{
    active: boolean | null | undefined;
    lastActiveAt: Date | null | undefined;
    nowMs: number;
    timeoutMs?: number;
}>): boolean {
    const timeoutMs = input.timeoutMs ?? resolvePresenceTimeoutConfig().sessionTimeoutMs;
    return input.active === true
        && input.lastActiveAt instanceof Date
        && Number.isFinite(input.lastActiveAt.getTime())
        && input.lastActiveAt.getTime() + timeoutMs > input.nowMs;
}

export function isMachinePresenceFresh(
    machine: Readonly<{ active: boolean; lastActiveAt: Date }>,
    nowMs: number,
    timeoutMs = resolvePresenceTimeoutConfig().machineTimeoutMs,
): boolean {
    return machine.active && isMachineHeartbeatFresh(machine, nowMs, timeoutMs);
}

/** A disconnected publisher can return until its last committed heartbeat expires. */
export function isMachineHeartbeatFresh(
    machine: Readonly<{ lastActiveAt: Date }>,
    nowMs: number,
    timeoutMs = resolvePresenceTimeoutConfig().machineTimeoutMs,
): boolean {
    return machinePresenceStartupGraceEndsAt(machine.lastActiveAt.getTime(), timeoutMs) > nowMs;
}

export function machinePresenceStartupGraceEndsAt(
    startedAt: number,
    timeoutMs = resolvePresenceTimeoutConfig().machineTimeoutMs,
): number {
    return startedAt + timeoutMs;
}

type TimedOutPresenceCandidate = {
    id: string;
    accountId: string;
    lastActiveAt: Date;
    kind?: MachineKind;
};
type MachinePresenceObservation = Readonly<{ accountId: string; machineId: string; lastActiveAt: Date }>;
export type MachineOfflinePublication = TimedOutPresenceCandidate & {
    recipientAccountIds: string[];
    wentOfflineAt: Date;
    caretaking: boolean;
    atDeadline: boolean;
    told: boolean;
};

/** Which computers answer, for a Workflow on a Machine Pool that an expiry here starts. */
let poolTransport: MachineDaemonPresenceSource | undefined;

export async function publishInactiveMachines(machines: readonly MachineOfflinePublication[]): Promise<void> {
    for (const machine of machines) {
        // Runner presence belongs to its Session, not broad Machine inventory.
        if (!isPersistentMachine(machine)) continue;
        if (machine.caretaking && !machine.atDeadline) scheduleLocalMachinePresenceDeadline({
            machineId: machine.id, accountId: machine.accountId, lastActiveAt: machine.lastActiveAt,
        });
        // A computer the Home runs may need its Happier started again.
        emitHostedPresetWake({ kind: 'machine', machineId: machine.id });
        for (const accountId of machine.recipientAccountIds) eventRouter.emitEphemeral({
            userId: accountId,
            payload: buildMachineActivityEphemeral(machine.id, false, machine.lastActiveAt.getTime()),
            recipientFilter: { type: 'user-scoped-only' },
        });
    }
    await Promise.all([
        submitMachineRemoteAlerts({
            machines: machines.filter(machine => !machine.caretaking || machine.told)
                .map(machine => ({ machineId: machine.id, accountId: machine.accountId })),
            phase: 'offline', async onOfflineSubmitted(accepted) {
                await Promise.all(machines.filter(machine => !machine.caretaking && accepted.has(machine.id) && isPersistentMachine(machine))
                    .map(machine => recordSubmittedMachineOfflineNotice({ machineId: machine.id, accountId: machine.accountId },
                        machine.wentOfflineAt.getTime())));
            } }),
        ...machines.map(machine => settleDeploymentsOnControllerOffline(machine.id, machine.wentOfflineAt)),
        ...(machines.length ? [import('@/app/workflows/workflowRunService').then(async ({ settleStoppedWorkflowRunsOnMachineOffline }) => {
            await Promise.all(machines.filter(isPersistentMachine).map(machine => settleStoppedWorkflowRunsOnMachineOffline(machine.id, poolTransport)));
        })] : []),
    ]);
}

async function persistMachineOfflineInTx(tx: Tx, machine: MachinePresenceRow, atDeadline = false) {
    if (await markMachinePresenceInactive(tx, { accountId: machine.accountId, machineId: machine.id,
        lastActiveAt: machine.lastActiveAt }) !== 1) return null;
    const recipientAccountIds = await resolveCurrentMachineRecipientAccountIdsInTx(tx, machine.id);
    const wentOfflineAt = await readTransactionDatabaseTime(tx);
    const occurredAt = Date.now();
    await retainMachinePresenceTransitionInTx(tx, { machineId: machine.id, active: false,
        occurredAt, recipientAccountIds });
    const enrollment = await readMachineCaretakingEnrollment(tx, machine);
    let told = false;
    if (enrollment) {
        if (atDeadline) told = await recordMachineCaretakingOutageInTx(tx, machine, enrollment, occurredAt);
        else await retainPendingMachineCaretakingInTx(tx, enrollment);
    }
    return { ...machine, recipientAccountIds, wentOfflineAt, caretaking: enrollment !== null, atDeadline, told };
}

/** A confirmed managed Stop withdraws server presence through the same owner as socket expiry. */
export async function markManagedMachineOfflineInTx(tx: Tx, machineId: string): Promise<MachineOfflinePublication | null> {
    const current = await lockMachinePresenceInTx(tx, machineId);
    if (!current || !current.active || current.revokedAt || current.replacedByMachineId) return null;
    return persistMachineOfflineInTx(tx, current);
}

/** Withdraw current socket presence, retaining an offline transition only when still active. */
export async function recordMachineDisconnect(
    identity: Readonly<{ accountId: string; machineId: string }>,
    isCurrentPublisher: () => Promise<boolean>,
    releasePublisher: () => Promise<void>,
): Promise<void> {
    const machine = await inTx(async tx => {
        const current = await lockMachinePresenceInTx(tx, identity.machineId);
        if (!current || current.accountId !== identity.accountId
            || current.revokedAt || current.replacedByMachineId || !await isCurrentPublisher()) return null;
        if (!current.active) {
            // A confirmed stop can precede the socket timeout. Readers now need the new socket census.
            const accountIds = await resolveCurrentMachineRecipientAccountIdsInTx(tx, current.id);
            await markAccountsChanged(tx, { accountIds, kind: 'machine', entityId: current.id });
            return null;
        }
        return persistMachineOfflineInTx(tx, current);
    }).finally(releasePublisher);
    if (machine) await publishInactiveMachines([machine]);
}

/** One real deadline per observed Machine; peer renewals are read at expiry. */
export function createMachinePresenceDeadlineOwner(timeoutMs = resolvePresenceTimeoutConfig().machineTimeoutMs) {
    const timers = new Map<string, { deadline: number; timer: NodeJS.Timeout }>();
    const inFlight = new Set<Promise<void>>();
    const silenceListeners = new Map<string, Set<() => void>>();
    const automatic = new Map<string, { receipt: AutomaticRestartReceipt; timer: NodeJS.Timeout }>();
    let stopped = false;
    const scheduleAutomatic = (receipt: AutomaticRestartReceipt, wakeAt = receipt.dueAt): void => {
        if (stopped) return;
        const current = automatic.get(receipt.machineId);
        if (current?.receipt.operationId === receipt.operationId) return;
        if (current && current.receipt.dueAt > receipt.dueAt) return;
        if (current) clearTimeout(current.timer);
        const timer = setTimeout(() => {
            automatic.delete(receipt.machineId);
            if (Date.now() < receipt.dueAt) {
                scheduleAutomatic(receipt);
                return;
            }
            const expiry = expireAutomaticMachineRestart(receipt, machine => isMachinePresenceFresh(machine, Date.now(), timeoutMs)).catch(error => {
                warn({ module: 'presence-timeout', error }, 'Automatic restart deadline failed');
                scheduleAutomatic(receipt, Date.now() + resolvePresenceTimeoutConfig().tickMs);
            }).finally(() => { inFlight.delete(expiry); });
            inFlight.add(expiry);
        }, Math.max(0, wakeAt - Date.now()));
        timer.unref?.();
        automatic.set(receipt.machineId, { receipt, timer });
    };
    const cancelAutomatic = (machineId: string, operationId: string): void => {
        const entry = automatic.get(machineId);
        if (entry?.receipt.operationId !== operationId) return;
        clearTimeout(entry.timer);
        automatic.delete(machineId);
    };
    async function resumeAutomatic() {
        const reconnectBy = machinePresenceStartupGraceEndsAt(Date.now(), timeoutMs);
        for await (const receipt of listAutomaticMachineRestartDeadlines(MACHINE_PRESENCE_BOOTSTRAP_PAGE_SIZE)) {
            if (stopped) return;
            // Give Machines the ordinary presence window to reconnect to this Home.
            scheduleAutomatic(receipt, Math.max(receipt.dueAt, reconnectBy));
        }
    }
    const schedule = (observation: MachinePresenceObservation, retryAtMs?: number, committed = false): void => {
        if (stopped) return;
        const timestamp = observation.lastActiveAt.getTime();
        const deadline = retryAtMs ?? timestamp + timeoutMs;
        const current = timers.get(observation.machineId);
        // A local committed observation supplies its next real deadline.
        // Bootstrap and peer enrollment may describe a retired row, so those
        // hints can only bring validation forward, never postpone it.
        if (current && (committed ? current.deadline === deadline : current.deadline <= deadline)) return;
        if (current) clearTimeout(current.timer);
        const timer = setTimeout(() => {
            timers.delete(observation.machineId);
            let databaseSettled = false;
            const expiry = withWebLatencyProducerTrace('producer.machine-presence-deadline', async () => {
                // Bootstrap and peer timers do not receive every committed beat.
                // A renewed observation needs one read, without taking a writer
                // lock or opening an expiry transaction. Actual expiry still
                // reads under the same row lock as the canonical presence writer.
                const observed = await db.machine.findUnique({ where: { id: observation.machineId },
                    select: { id: true, accountId: true, kind: true, active: true, lastActiveAt: true,
                        revokedAt: true, replacedByMachineId: true } });
                if (!observed || observed.revokedAt || observed.replacedByMachineId) return { kind: 'silenced' as const };
                if (isMachineHeartbeatFresh(observed, Date.now(), timeoutMs)) return { kind: 'renewed' as const, machine: observed };
                // A peer may have observed the disconnect before this deadline fired.
                if (!observed.active && !isPendingMachineCaretaking(await readMachineCaretakingEnrollment(db, observed))) {
                    return { kind: 'silenced' as const };
                }
                return inTx(async tx => {
                    const machine = await lockMachinePresenceInTx(tx, observation.machineId);
                    if (!machine || machine.revokedAt || machine.replacedByMachineId) return { kind: 'silenced' as const };
                    if (isMachineHeartbeatFresh(machine, Date.now(), timeoutMs)) return { kind: 'renewed' as const, machine };
                    if (!machine.active) {
                        const enrollment = await readMachineCaretakingEnrollment(tx, machine);
                        if (isPendingMachineCaretaking(enrollment)
                            && await recordMachineCaretakingOutageInTx(tx, machine, enrollment)) {
                            return { kind: 'told' as const, machine };
                        }
                        return { kind: 'silenced' as const };
                    }
                    const expired = await persistMachineOfflineInTx(tx, machine, true);
                    return expired ? { kind: 'expired' as const, machine: expired } : null;
                });
            }).then(async result => {
                // A publication failure after commit is deliberately not
                // replayed. Only an uncommitted SQL deadline retains custody.
                databaseSettled = true;
                if (result?.kind === 'renewed') schedule({ accountId: result.machine.accountId,
                    machineId: result.machine.id, lastActiveAt: result.machine.lastActiveAt });
                else if (result) {
                    silenceListeners.get(observation.machineId)?.forEach(listener => listener());
                    if (result.kind === 'expired') await publishInactiveMachines([result.machine]);
                    if (result.kind === 'told') await submitMachineRemoteAlerts({
                        phase: 'offline', machines: [{ machineId: result.machine.id, accountId: result.machine.accountId }],
                    });
                }
            });
            inFlight.add(expiry);
            void expiry.catch(error => {
                warn({ module: 'presence-timeout', error }, 'Machine deadline failed');
                if (!databaseSettled) schedule(observation, Date.now() + resolvePresenceTimeoutConfig().tickMs);
            })
                .finally(() => { inFlight.delete(expiry); });
            return expiry;
        // Node's native timer range; a longer stored future observation is re-read at the next wake.
        }, Math.max(0, Math.min(2_147_483_647, deadline - Date.now())));
        timer.unref?.();
        timers.set(observation.machineId, { deadline, timer });
    };
    return {
        subscribeToSilence(machineId: string, listener: () => void): () => void {
            const listeners = silenceListeners.get(machineId) ?? new Set();
            listeners.add(listener);
            silenceListeners.set(machineId, listeners);
            return () => {
                if (listeners.delete(listener) && listeners.size === 0) silenceListeners.delete(machineId);
            };
        },
        schedule(observation: MachinePresenceObservation): void { schedule(observation); },
        renew(observation: MachinePresenceObservation): void { schedule(observation, undefined, true); },
        scheduleAutomatic,
        cancelAutomatic,
        resumeAutomatic,
        async start(): Promise<void> {
            await resumeAutomatic();
            let afterId: string | undefined;
            while (!stopped) {
                const machines = await db.machine.findMany({
                    where: {
                        active: true,
                        revokedAt: null,
                        replacedByMachineId: null,
                        ...(afterId ? { id: { gt: afterId } } : {}),
                    },
                    orderBy: { id: "asc" },
                    take: MACHINE_PRESENCE_BOOTSTRAP_PAGE_SIZE,
                    select: { id: true, accountId: true, lastActiveAt: true },
                });
                for (const machine of machines) schedule({ ...machine, machineId: machine.id });
                if (machines.length < MACHINE_PRESENCE_BOOTSTRAP_PAGE_SIZE) break;
                afterId = machines[machines.length - 1]!.id;
            }
            for await (const machine of listPendingMachineCaretaking(MACHINE_PRESENCE_BOOTSTRAP_PAGE_SIZE)) {
                if (stopped) return;
                schedule({ ...machine, machineId: machine.id });
            }
        },
        async stop(): Promise<void> {
            stopped = true;
            for (const { timer } of timers.values()) clearTimeout(timer);
            timers.clear();
            silenceListeners.clear();
            for (const { timer } of automatic.values()) clearTimeout(timer);
            automatic.clear();
            await Promise.allSettled([...inFlight]);
        },
    };
}

let localMachineDeadlineOwner: ReturnType<typeof createMachinePresenceDeadlineOwner> | null = null;
export function subscribeToLocalMachineSilence(machineId: string, listener: () => void): () => void {
    localMachineDeadlineOwner ??= createMachinePresenceDeadlineOwner();
    return localMachineDeadlineOwner.subscribeToSilence(machineId, listener);
}

export function scheduleLocalMachinePresenceDeadline(observation: MachinePresenceObservation): void {
    if (shutdownSignal.aborted) return;
    localMachineDeadlineOwner ??= createMachinePresenceDeadlineOwner();
    localMachineDeadlineOwner.schedule(observation);
}
export function cancelLocalAutomaticRestartDeadline(machineId: string, operationId: string): void {
    localMachineDeadlineOwner?.cancelAutomatic(machineId, operationId);
}

/** A split-role Monitor worker also owns the return deadlines it dispatches. */
export function resumeLocalAutomaticRestartDeadlines(): Promise<void> {
    localMachineDeadlineOwner ??= createMachinePresenceDeadlineOwner();
    return localMachineDeadlineOwner.resumeAutomatic();
}

export function scheduleLocalAutomaticRestartDeadline(receipt: AutomaticRestartReceipt): void {
    if (shutdownSignal.aborted) return;
    localMachineDeadlineOwner ??= createMachinePresenceDeadlineOwner();
    localMachineDeadlineOwner.scheduleAutomatic(receipt);
}
/** Only the canonical presence writer calls this after its observation commits. */
export function renewLocalMachinePresenceDeadline(observation: MachinePresenceObservation): void {
    if (shutdownSignal.aborted) return;
    localMachineDeadlineOwner ??= createMachinePresenceDeadlineOwner();
    localMachineDeadlineOwner.renew(observation);
}
export async function startLocalMachinePresenceTimeout(): Promise<{ stop(): Promise<void> }> {
    const owner = localMachineDeadlineOwner ??= createMachinePresenceDeadlineOwner();
    await owner.start();
    return { stop: stopLocalMachinePresenceTimeout };
}
export async function stopLocalMachinePresenceTimeout(): Promise<void> {
    const owner = localMachineDeadlineOwner;
    if (!owner) return;
    await owner.stop();
    if (localMachineDeadlineOwner === owner) localMachineDeadlineOwner = null;
}

const expiredSessionListeners = new Set<(sessionIds: readonly string[]) => void>();

/** Tells this process which Sessions lost a publisher that never closed them. */
export function subscribeToExpiredSessions(listener: (sessionIds: readonly string[]) => void): () => void {
    expiredSessionListeners.add(listener);
    return () => { expiredSessionListeners.delete(listener); };
}

/** Session batching retains the publisher's lifecycle effects; Machines never scan. */
export async function runPresenceTimeoutTick(timeoutConfig: PresenceTimeoutConfig): Promise<Date> {
    const cutoff = new Date(Date.now() - timeoutConfig.sessionTimeoutMs);
    try {
        let cursor: Readonly<{ lastActiveAt: Date; id: string }> | undefined;
        while (true) {
            const sessions = await db.session.findMany({
                where: {
                    active: true,
                    archivedAt: null,
                    lastActiveAt: {
                        lte: cutoff,
                    },
                    ...(cursor
                        ? {
                            OR: [
                                { lastActiveAt: { gt: cursor.lastActiveAt } },
                                { lastActiveAt: cursor.lastActiveAt, id: { gt: cursor.id } },
                            ],
                        }
                        : {}),
                },
                orderBy: [{ lastActiveAt: "asc" }, { id: "asc" }],
                take: SESSION_PRESENCE_EXPIRY_BATCH_SIZE,
                select: { id: true, accountId: true, lastActiveAt: true },
            });
            if (sessions.length === 0) break;
            const candidateBySessionId = new Map(sessions.map((session) => [session.id, session]));
            const expiryResults = await expireSessionPublisherCandidates({
                candidates: sessions.map((session) => ({
                    sessionId: session.id,
                    observedFence: session.lastActiveAt,
                })),
                poolTransport,
            });
            const expiredIds = expiryResults.flatMap(result => result.status === 'expired' ? [result.sessionId] : []);
            if (expiredIds.length > 0) for (const listener of expiredSessionListeners) listener(expiredIds);
            for (const result of expiryResults) {
                if (result.status !== "expired") continue;
                const session = result.recipientProjection
                    ?? await loadSessionTranscriptPublicationRecipientProjection(result.sessionId);
                if (session) {
                    for (const { accountId, cursor: recipientCursor } of result.recipientCursors) {
                        const projection = projectSessionTranscriptPublicationRealtimeProjection(
                            { active: false, activeAt: result.activeAt.getTime() },
                            session,
                            accountId,
                        );
                        if (projection.kind === "suppress") continue;
                        eventRouter.emitUpdate({
                            userId: accountId,
                            payload: buildUpdateSessionUpdate(
                                result.sessionId,
                                recipientCursor,
                                randomKeyNaked(12),
                                undefined,
                                undefined,
                                projection.value,
                            ),
                            recipientFilter: { type: "all-interested-in-session", sessionId: result.sessionId },
                        });
                    }
                }
                if (result.activationHint) {
                    await emitPendingActivationHint({
                        sessionId: result.sessionId,
                        changedByAccountId: result.activationHint.activationTarget.accountId,
                        pendingCount: result.activationHint.pendingCount,
                        pendingBlockedCount: result.activationHint.pendingBlockedCount,
                        pendingVersion: result.activationHint.pendingVersion,
                        recipientCursors: [...result.recipientCursors],
                        activationTarget: result.activationHint.activationTarget,
                    });
                }
                const candidate = candidateBySessionId.get(result.sessionId);
                if (!candidate) continue;
                eventRouter.emitEphemeral({
                    userId: candidate.accountId,
                    payload: buildSessionActivityEphemeral(result.sessionId, false, result.activeAt.getTime(), false),
                    recipientFilter: { type: 'user-scoped-only' }
                });
            }
            if (sessions.length < SESSION_PRESENCE_EXPIRY_BATCH_SIZE) break;
            const last = sessions[sessions.length - 1]!;
            cursor = { lastActiveAt: last.lastActiveAt, id: last.id };
        }
    } catch (error) {
        if (!isRetryableSqliteWriteError(error)) throw error;
        warn({ module: "presence-timeout", error }, "Transient DB error while timing out sessions");
        throw error;
    }
    return cutoff;
}

/** One next-due Session wake also carries failed startup enrollment until it succeeds. */
export function createSessionPresenceDeadlineOwner(config = resolvePresenceTimeoutConfig()) {
    let timer: NodeJS.Timeout | null = null;
    let deadline = Number.POSITIVE_INFINITY;
    let stopped = false;
    // Sessions get the ordinary presence window to reconnect to this Home, like Machines:
    // while the Home was away it could not hear them, so its absence is not their silence.
    let reconnectBy = 0;
    let seedMachines: (() => Promise<void>) | undefined;
    const inFlight = new Set<Promise<void>>();
    const scheduleAt = (next: number): void => {
        if (stopped || timer && deadline <= next) return;
        if (timer) clearTimeout(timer);
        deadline = next;
        timer = setTimeout(() => {
            timer = null;
            deadline = Number.POSITIVE_INFINITY;
            const sweep = Date.now() < reconnectBy ? Promise.resolve(undefined) : runPresenceTimeoutTick(config);
            return reconcile(sweep.then(async cutoff => {
                await retryHomePublisherRetirements().catch(error =>
                    retry(error, 'Home publisher retirement failed'));
                await seed(cutoff);
            }));
        }, Math.max(0, Math.min(2_147_483_647, next - Date.now())));
        timer.unref?.();
    };
    const seed = async (sweptThrough?: Date): Promise<void> => {
        if (stopped) return;
        // A completed sweep may leave due rows active when this process owns their publisher.
        const next = await db.session.findFirst({ where: { active: true, archivedAt: null,
            ...(sweptThrough ? { lastActiveAt: { gt: sweptThrough } } : {}),
        }, orderBy: { lastActiveAt: 'asc' }, select: { lastActiveAt: true } });
        if (next) scheduleAt(Math.max(next.lastActiveAt.getTime() + config.sessionTimeoutMs, reconnectBy));
    };
    const retry = (error: unknown, message: string): void => {
        warn({ module: 'presence-timeout', code: readDatabaseErrorCode(error), error }, message);
        scheduleAt(Date.now() + config.tickMs);
    };
    const reconcile = (sessionWork: Promise<void>): Promise<void> => {
        const work = (async () => {
            const sessions = sessionWork.catch(error => retry(error, 'Session deadline reconciliation failed'));
            const enroll = seedMachines;
            if (enroll) {
                // Claim the seed while it runs so a Session wake cannot repeat the Machine census.
                seedMachines = undefined;
                try {
                    await enroll();
                } catch (error) {
                    seedMachines = enroll;
                    retry(error, 'Machine deadline enrollment failed');
                }
            }
            await sessions;
        })().finally(() => { inFlight.delete(work); });
        inFlight.add(work);
        return work;
    };
    return {
        schedule(lastActiveAt: Date): void { scheduleAt(lastActiveAt.getTime() + config.sessionTimeoutMs); },
        scheduleRetirement(): void { scheduleAt(Date.now() + config.tickMs); },
        async start(enrollMachines?: () => Promise<void>): Promise<void> {
            if (stopped) return;
            seedMachines = enrollMachines;
            reconnectBy = machinePresenceStartupGraceEndsAt(Date.now(), config.sessionTimeoutMs);
            await reconcile(seed());
        },
        async stop(): Promise<void> {
            stopped = true;
            if (timer) clearTimeout(timer);
            timer = null;
            await Promise.allSettled([...inFlight]);
        },
    };
}

let sessionDeadlineOwner: ReturnType<typeof createSessionPresenceDeadlineOwner> | null = null;

/** Notifications enroll deadlines only; locked persisted rows decide expiry. */
export function schedulePresenceDeadline(observation: PresenceDeadlineNotification): void {
    if (shutdownSignal.aborted) return;
    const lastActiveAt = new Date(observation.activeAt);
    if (observation.kind === 'machine') scheduleLocalMachinePresenceDeadline({
        accountId: observation.accountId, machineId: observation.id, lastActiveAt,
    });
    else sessionDeadlineOwner?.schedule(lastActiveAt);
}

export function scheduleHomePublisherRetirement(): void {
    sessionDeadlineOwner?.scheduleRetirement();
}

/** Prepare before listening; seed only after the realtime transport is ready. */
export function preparePresenceTimeouts(): { start(readMachinePresence?: ReadMachineDaemonPresence): Promise<void>; stop(): Promise<void> } {
    const machines = localMachineDeadlineOwner ??= createMachinePresenceDeadlineOwner();
    const sessions = sessionDeadlineOwner ??= createSessionPresenceDeadlineOwner();
    return {
        start(readMachinePresence) {
            poolTransport = readMachinePresence && { readMachinePresence };
            return sessions.start(machines.start);
        },
        async stop() {
            await Promise.all([stopLocalMachinePresenceTimeout(), sessions.stop()]);
            if (sessionDeadlineOwner === sessions) sessionDeadlineOwner = null;
        },
    };
}
