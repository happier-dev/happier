import { z } from 'zod/mini';
import { MachinePoolCapacityWaitV1Schema, MachinePoolWorkerStartV1Schema } from '@happier-dev/protocol/machines/pools/v1';

import { SESSION_PREPARATION_FAILURE_PREVIEWS } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { projectDaemonSpawnUnavailable, projectSessionSpawnCapacityRefusal, type SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { readAutomaticPoolWorkerAvailabilityWait } from './startingMachinePoolWorkers';

export const EXECUTION_RUN_ADMISSION_PATH = '/execution-run/admission';
export const DaemonAdmissionRefusalCodeSchema = z.enum(['daemon_draining', 'daemon_shutting_down']);
const runWorkerScope = {
    runId: z.string().check(z.minLength(1)),
    runnerPid: z.number().check(z.int(), z.positive()),
    sessionId: z.nullable(z.string().check(z.minLength(1))),
};
const ExecutionRunDaemonWorkerEventSchema = z.discriminatedUnion('event', [
    z.strictObject({ event: z.literal('start'), ...runWorkerScope, poolWorkerStart: z.optional(MachinePoolWorkerStartV1Schema) }),
    z.strictObject({ event: z.literal('settled'), ...runWorkerScope }),
]);
export type ExecutionRunDaemonWorkerEvent = z.infer<typeof ExecutionRunDaemonWorkerEventSchema>;
export const ExecutionRunDaemonAdmissionRequestSchema = z.union([z.strictObject({}), ExecutionRunDaemonWorkerEventSchema]);
export const ExecutionRunDaemonAdmissionResponseSchema = z.union([
    z.strictObject({ admitted: z.literal(true) }),
    z.strictObject({ admitted: z.literal(false), reason: z.union([
        DaemonAdmissionRefusalCodeSchema,
        z.literal('daemon_admission_unavailable'),
    ]) }),
    z.strictObject({ admitted: z.literal(false), wait: MachinePoolCapacityWaitV1Schema }),
]);

type DaemonAdmissionRefusalCode = z.infer<typeof DaemonAdmissionRefusalCodeSchema>;
type AdmissionDecision = 'wait' | DaemonAdmissionRefusalCode | undefined;

type PrepareWorkflowStop = (sessionIds: ReadonlySet<string>, signal: AbortSignal, endsSessions: boolean) => Promise<void> | undefined;

export type DaemonAdmissionDrain = Readonly<{
    readSessionSpawnAdmission(): AdmissionDecision;
    readDaemonWorkAdmission(neededForSessionEnd?: boolean): AdmissionDecision;
    isQuiescing(): boolean;
    isFinalShutdown(): boolean;
    shutdownSignal: AbortSignal;
    isPublicationQuiescing(): boolean;
    /** Release withdraws only this caller's contribution and is idempotent. */
    beginTemporaryDrain(endsSessions?: boolean): () => void;
    /** Retain drain refusal permanently after an irreversible lifecycle effect (e.g. reboot dispatch). */
    beginRetainedDrain(): void;
    beginUnusedStopDrain(): void;
    resumeUnusedStop(): void;
    beginShutdown(): void;
    registerWorkflowStop(prepare: PrepareWorkflowStop): () => void;
    wasPreparedWorkflowStop(recordId: string): boolean;
    registerPreparedWorkflowStop(recordId: string, parentAttempt: number): void;
    ownsPreparedWorkflowStop(recordId: string, parentAttempt: number | undefined): boolean;
    prepareWorkflowStop(sessionIds: ReadonlySet<string>, endsSessions: boolean): void;
    joinWorkflowStopFacts(shutdownBudget: AbortSignal): Promise<void>;
    notifyPluginHandoffChanged(): void;
    subscribe(listener: () => void): () => void;
}>;

/** One daemon lifecycle decision; plugin handoff retains its own exclusion custody. */
export function createDaemonAdmissionDrain(params: Readonly<{
    isPluginHandoffQuiescing?: () => boolean;
    isShutdownRequested?: () => boolean;
}> = {}): DaemonAdmissionDrain {
    const shutdown = new AbortController();
    const preparedWorkflowStops = new Map<string, number>();
    const workflowStops = new Set<PrepareWorkflowStop>();
    const workflowStopWrites = new Set<Promise<void>>();
    const workflowStopLifetime = new AbortController();
    let temporaryDrains = 0;
    let sessionEndDrains = 0;
    let retainedDrain = false;
    let unusedStop = false;
    const listeners = new Set<() => void>();
    const isFinalShutdown = () => shutdown.signal.aborted || params.isShutdownRequested?.() === true;
    const isPublicationQuiescing = () => isFinalShutdown() || params.isPluginHandoffQuiescing?.() === true;
    const isQuiescing = () => retainedDrain || unusedStop || temporaryDrains > 0 || isPublicationQuiescing();
    const notify = () => { for (const listener of listeners) listener(); };
    return {
        isQuiescing,
        isFinalShutdown,
        shutdownSignal: shutdown.signal,
        isPublicationQuiescing,
        readDaemonWorkAdmission: neededForSessionEnd => {
            if (isFinalShutdown() || (neededForSessionEnd && sessionEndDrains > 0)) return 'daemon_shutting_down';
            return isQuiescing() ? 'wait' : undefined;
        },
        readSessionSpawnAdmission: () => {
            if (isFinalShutdown()) return 'daemon_shutting_down';
            if (retainedDrain || unusedStop) return 'daemon_draining';
            if (temporaryDrains > 0 || params.isPluginHandoffQuiescing?.() === true) return 'wait';
            return undefined;
        },
        beginTemporaryDrain: endsSessions => {
            if (isFinalShutdown()) return () => {};
            const wasQuiescing = isQuiescing();
            const startsEndingSessions = endsSessions && sessionEndDrains === 0;
            temporaryDrains += 1;
            if (endsSessions) sessionEndDrains += 1;
            if (!wasQuiescing || startsEndingSessions) notify();
            let released = false;
            return () => {
                if (released) return;
                released = true;
                temporaryDrains -= 1;
                if (endsSessions) sessionEndDrains -= 1;
                if (!isQuiescing()) notify();
            };
        },
        beginRetainedDrain: () => {
            if (retainedDrain || isFinalShutdown()) return;
            retainedDrain = true;
            notify();
        },
        beginUnusedStopDrain: () => {
            if (unusedStop || isFinalShutdown()) return;
            unusedStop = true;
            for (const listener of listeners) listener();
        },
        resumeUnusedStop: () => {
            if (!unusedStop || isFinalShutdown()) return;
            unusedStop = false;
            for (const listener of listeners) listener();
        },
        registerWorkflowStop: prepare => {
            workflowStops.add(prepare);
            return () => { workflowStops.delete(prepare); };
        },
        wasPreparedWorkflowStop: recordId => preparedWorkflowStops.has(recordId),
        registerPreparedWorkflowStop: (recordId, parentAttempt) => { preparedWorkflowStops.set(recordId, parentAttempt); },
        ownsPreparedWorkflowStop: (recordId, parentAttempt) => parentAttempt !== undefined
            && preparedWorkflowStops.get(recordId) === parentAttempt,
        prepareWorkflowStop: (sessionIds, endsSessions) => {
            for (const prepare of workflowStops) {
                const write = prepare(sessionIds, workflowStopLifetime.signal, endsSessions);
                if (!write) continue;
                const settled = write.catch(() => {}).finally(() => { workflowStopWrites.delete(settled); });
                workflowStopWrites.add(settled);
            }
        },
        joinWorkflowStopFacts: async budget => {
            if (workflowStopWrites.size === 0) return;
            const onExpiry = () => workflowStopLifetime.abort(budget.reason);
            budget.addEventListener('abort', onExpiry, { once: true });
            if (budget.aborted) onExpiry();
            try {
                await Promise.race([Promise.all(workflowStopWrites), new Promise<void>(resolve => {
                    if (workflowStopLifetime.signal.aborted) resolve();
                    else workflowStopLifetime.signal.addEventListener('abort', () => resolve(), { once: true });
                })]);
            } finally {
                budget.removeEventListener('abort', onExpiry);
            }
        },
        beginShutdown: () => {
            if (shutdown.signal.aborted) return;
            shutdown.abort();
            notify();
        },
        notifyPluginHandoffChanged: () => { for (const listener of listeners) listener(); },
        subscribe: (listener) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
    };
}

function waitForAdmissionDecision(drain: DaemonAdmissionDrain, read: () => AdmissionDecision, signal?: AbortSignal) {
    return new Promise<DaemonAdmissionRefusalCode | undefined>((resolve, reject) => {
        const cleanup = () => { unsubscribe(); signal?.removeEventListener('abort', abort); };
        const check = () => {
            const decision = read();
            if (decision === 'wait') return;
            cleanup();
            resolve(decision);
        };
        const abort = () => { cleanup(); reject(signal?.reason); };
        const unsubscribe = drain.subscribe(check);
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) abort(); else check();
    });
}

/** Park new claimed leaf starts without releasing their incumbent custody. */
export async function waitForDaemonAdmission(drain: DaemonAdmissionDrain, signal?: AbortSignal): Promise<void> {
    const refusal = await waitForDaemonWorkAdmission(drain, signal);
    if (refusal) throw Object.assign(new Error('Daemon is shutting down'), { code: refusal });
}

export async function waitForDaemonWorkAdmission(drain: DaemonAdmissionDrain, signal?: AbortSignal, neededForSessionEnd?: boolean) {
    signal?.throwIfAborted();
    const read = () => drain.readDaemonWorkAdmission(neededForSessionEnd);
    const decision = read();
    return decision === 'wait' ? await waitForAdmissionDecision(drain, read, signal) : decision;
}

/** A refusal here proves that the daemon never admitted the launch. */
export function projectSessionSpawnAdmissionRefusal(
    code: DaemonAdmissionRefusalCode,
    machineId: string,
    worker: SpawnSessionOptions['poolWorkerStart'],
    message: string = SESSION_PREPARATION_FAILURE_PREVIEWS[code],
) {
    const wait = code === 'daemon_shutting_down' ? readAutomaticPoolWorkerAvailabilityWait(worker, machineId) : undefined;
    return wait ? projectSessionSpawnCapacityRefusal(wait) : projectDaemonSpawnUnavailable(code, message);
}

/** A reversible read can finish normally. A committed Stop owns the guest until explicit reopen. */
export async function waitForSessionSpawnAdmission(drain: DaemonAdmissionDrain, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const decision = drain.readSessionSpawnAdmission();
    return decision === 'wait' ? await waitForAdmissionDecision(drain, drain.readSessionSpawnAdmission, signal) : decision;
}
