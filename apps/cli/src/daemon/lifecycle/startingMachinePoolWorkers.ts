import type {
    MachinePoolCapacityBlockerV1,
    MachinePoolCapacityWaitV1,
    MachinePoolWorkerStartV1,
} from '@happier-dev/protocol/machines/pools/v1';

// The Home checks both receiver reachability and room for this blocker.
export function readAutomaticPoolWorkerAvailabilityWait(
  worker: MachinePoolWorkerStartV1 | undefined, machineId: string,
): MachinePoolCapacityWaitV1 | undefined {
  return worker?.startOrigin === 'automatic'
    ? { kind: 'waiting_for_capacity', poolId: worker.poolId, blockers: [{ machineId, reason: 'machine_busy' }] }
    : undefined;
}

type Admission = Readonly<{ admitted: true } | { admitted: false; wait: MachinePoolCapacityWaitV1 }>;
type WorkerKey = string | symbol;
type WorkerRunner = Readonly<{ runnerPid: number; sessionId: string }>;

/** The daemon owns this set for both Session starts and Run starts. */
export function createStartingMachinePoolWorkers(params: {
    machineId: () => string;
    readPressure: (pool: MachinePoolWorkerStartV1) => 'full' | 'room' | 'unreported';
}) {
    const starting = new Map<WorkerKey, WorkerRunner | undefined>();
    return {
        begin(key: WorkerKey, pool?: MachinePoolWorkerStartV1, runner?: WorkerRunner): Admission {
            if (starting.has(key)) return { admitted: true };
            if (pool?.startOrigin === 'automatic') {
                const reason: MachinePoolCapacityBlockerV1['reason'] | undefined = params.readPressure(pool) === 'full'
                    ? 'machine_busy'
                    : pool.sessionsPerMachine !== undefined && starting.size >= pool.sessionsPerMachine
                        ? 'session_target_reached'
                        : undefined;
                if (reason) return { admitted: false, wait: {
                    kind: 'waiting_for_capacity', poolId: pool.poolId,
                    blockers: [{ machineId: params.machineId(), reason }],
                } };
            }
            starting.set(key, runner);
            return { admitted: true };
        },
        end(key: WorkerKey) { starting.delete(key); },
        endForRunner(runner: WorkerRunner) {
            for (const [key, owner] of starting) {
                if (owner?.runnerPid === runner.runnerPid && owner.sessionId === runner.sessionId) starting.delete(key);
            }
        },
    };
}

export type StartingMachinePoolWorkers = ReturnType<typeof createStartingMachinePoolWorkers>;
